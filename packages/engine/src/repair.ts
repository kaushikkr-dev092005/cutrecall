import { analyzeCampaign, campaignDigest, type CampaignAnalysis, type Finding } from './analysis.ts';
import { CampaignIndex } from './graph.ts';
import { traceEdit } from './exposure.ts';
import { childRangeOf } from './mapping.ts';
import { assetKey, editKey, type Campaign, type ChildRef, type CostModel, type Delivery, type EditRevision, type Mapping, type Placement } from './model.ts';
import { type Span, intersect, inclusiveLabel, union } from './interval.ts';
import { add, rat } from './rational.ts';
import { parseInstant, toIsoInZone } from './time.ts';
import { policyApplies } from './policy.ts';
import { solveCover, planCost, type CoverItem, type SolveResult } from './solver.ts';
import { digestOf } from './hash.ts';

export type EditChange =
  | { readonly kind: 'replace-child'; readonly editKey: string; readonly occurrenceId: string; readonly child: ChildRef }
  | { readonly kind: 'slip'; readonly editKey: string; readonly occurrenceId: string; readonly by: number }
  | { readonly kind: 'trim'; readonly editKey: string; readonly occurrenceId: string; readonly head: number; readonly tail: number }
  | { readonly kind: 'reschedule'; readonly deliveryId: string; readonly publishAt: string };

export interface Candidate extends CoverItem {
  readonly kind: 'shared-edit' | 'substitute' | 'slip' | 'trim' | 'reschedule';
  readonly category: 'edit' | 'schedule';
  readonly label: string;
  readonly description: string;
  readonly changes: readonly EditChange[];
  readonly sideEffects: readonly string[];
  readonly prerequisites: readonly string[];
  /** Deliveries whose timeline this candidate changes. */
  readonly deliveries: readonly string[];
}

export interface PlanOptions {
  readonly mode?: 'preserve-launch' | 'allow-rescheduling';
  readonly costs?: Partial<CostModel>;
  readonly locked?: readonly string[];
  readonly excluded?: readonly string[];
  readonly method?: 'auto' | 'exact' | 'greedy';
  readonly timeBudgetMs?: number;
  readonly nodeLimit?: number;
}

export interface RepairPlan {
  readonly inputDigest: string;
  readonly mode: 'preserve-launch' | 'allow-rescheduling';
  readonly costModel: CostModel;
  readonly requirements: readonly { readonly id: string; readonly deliveryId: string; readonly label: string }[];
  readonly candidates: readonly Candidate[];
  readonly solve: SolveResult;
  readonly chosen: readonly Candidate[];
  readonly editCost: number;
  readonly reExports: readonly string[];
  readonly reviews: readonly string[];
  /** Result of re-analyzing the sandbox copy with the plan applied. */
  readonly after?: { readonly holds: readonly string[]; readonly newViolations: readonly string[]; readonly residual: readonly string[]; readonly analysis: CampaignAnalysis; readonly campaign: Campaign };
  readonly runnerUp?: { readonly chosen: readonly Candidate[]; readonly cost: number; readonly why: string };
  readonly unsupported: readonly string[];
}

const placementId = (k: string, occ: string): string => `${k}/${occ}`;

/** Requirements are prohibited occurrences: violation findings under applicable policy. */
export function requirementsOf(a: CampaignAnalysis): Finding[] {
  return a.deliveries.flatMap((d) => d.violations);
}

export function generateCandidates(c: Campaign, a: CampaignAnalysis, opts: PlanOptions = {}): { candidates: Candidate[]; unsupported: string[] } {
  const ix = a.index;
  const costs: CostModel = { ...c.costModel, ...opts.costs };
  const reqs = requirementsOf(a);
  const out = new Map<string, Candidate>();
  const unsupported: string[] = [];
  const locked = new Set([...(opts.locked ?? []), ...c.deliveries.filter((d) => d.locked).map((d) => d.id)]);

  /** Deliveries (and intermediate renders) whose content includes edit k, which must be re-exported if k changes. */
  const downstream = (k: string): { deliveries: string[]; artifacts: string[] } => {
    const keys = new Set([k, ...ix.ancestors(`edit:${k}`)]);
    const deliveries = c.deliveries.filter((d) => keys.has(editKey(d.edit))).map((d) => d.id);
    const artifacts = c.manifests.filter((m) => keys.has(editKey(m.edit)) && !c.deliveries.some((d) => d.render?.artifactSha256 === m.sha256)).map((m) => m.artifactId);
    return { deliveries, artifacts };
  };
  const coversVia = (pids: Set<string>) => reqs.filter((f) => f.path.some((s) => pids.has(placementId(s.editKey, s.occurrenceId)))).map((f) => f.id);
  const make = (cand: Omit<Candidate, 'reExports' | 'reviews' | 'deliveries'> & { editKeys: string[] }): void => {
    const ds = new Set<string>(), arts = new Set<string>();
    for (const k of cand.editKeys) {
      const d = downstream(k);
      d.deliveries.forEach((x) => ds.add(x));
      d.artifacts.forEach((x) => arts.add(x));
    }
    if ([...ds].some((x) => locked.has(x)) && cand.category === 'edit') return;
    if (!cand.covers.length || out.has(cand.id) || opts.excluded?.includes(cand.id)) return;
    const sideEffects = [...cand.sideEffects];
    const unaffected = [...ds].filter((x) => !reqs.some((f) => f.deliveryId === x && cand.covers.includes(f.id)));
    if (unaffected.length) sideEffects.push(`also changes ${unaffected.join(', ')}, which needs a fresh export and review`);
    const { editKeys: _e, ...rest } = cand;
    out.set(cand.id, {
      ...rest,
      sideEffects,
      deliveries: [...ds].sort(),
      reExports: [...[...ds].map((x) => `delivery:${x}`), ...[...arts].map((x) => `render:${x}`)].sort(),
      reviews: [...ds].map((x) => `delivery:${x}`).sort(),
    });
  };

  // Group placements that sit on a restricted path.
  const seen = new Set<string>();
  for (const f of reqs) {
    const restriction = c.restrictions.find((r) => r.id === f.restrictionId)!;
    f.path.forEach((step, depth) => {
      const pid = placementId(step.editKey, step.occurrenceId);
      if (seen.has(`${pid}|${f.restrictionId}`)) return;
      seen.add(`${pid}|${f.restrictionId}`);
      const e = ix.edit(step.editKey)!;
      const p = e.placements.find((x) => x.occurrenceId === step.occurrenceId)!;
      const isLeaf = depth === f.path.length - 1;
      // Restricted frames in this placement's child coordinates.
      const childRestricted: Span[] = isLeaf
        ? c.restrictions.filter((r) => p.child.kind === 'asset' && r.asset.id === p.child.id && r.asset.revision === p.child.revision).map((r) => r.span)
        : childHitSpans(ix, c, f.path[depth + 1]!.editKey);
      const covers = coversVia(new Set([pid]));

      // Re-conform to a newer render of the same parent edit that no longer carries the restricted frames.
      if (p.child.kind === 'artifact') {
        const sha = p.child.sha256;
        const old = c.manifests.find((m) => m.sha256 === sha);
        if (old) {
          for (const m of c.manifests) {
            if (m.edit.id !== old.edit.id || m.edit.revision <= old.edit.revision || m.frames !== old.frames) continue;
            const clean = c.restrictions.every((r) => traceEdit(ix, r, editKey(m.edit)).length === 0);
            if (!clean) continue;
            make({
              id: `reconform:${pid}:${m.artifactId}`,
              kind: 'substitute',
              category: 'edit',
              label: `Re-conform ${p.label} in ${e.label} to ${m.artifactId}`,
              description: `${e.label} was cut from the old render ${old.artifactId}. Swap in the corrected render ${m.artifactId} (same ${m.frames} frames, rendered from ${editKey(m.edit)}) at output ${inclusiveLabel(p.parentSpan)}.`,
              covers,
              editCost: costs.substitute,
              touches: [pid],
              changes: [{ kind: 'replace-child', editKey: step.editKey, occurrenceId: p.occurrenceId, child: { kind: 'artifact', sha256: m.sha256 } }],
              sideEffects: ['frame content outside the removed shot may differ if the corrected render changed other shots; verify the new export'],
              prerequisites: [`corrected render ${m.artifactId} available`],
              editKeys: [step.editKey],
            });
          }
        }
      }
      if (isLeaf && p.child.kind === 'asset') {
        const childAsset = p.child;
        const alt = c.alternates.find((x) => x.for.id === childAsset.id && x.for.revision === childAsset.revision);
        const range = childRangeOf(p);
        const altAsset = alt ? ix.assets.get(assetKey(alt.asset)) : undefined;
        if (alt && altAsset && range && range.start >= altAsset.available.start && range.end <= altAsset.available.end) {
          if (p.sharedEditId) {
            const members = c.edits.flatMap((ed) => ed.placements.filter((q) => q.sharedEditId === p.sharedEditId && q.child.kind === 'asset' && q.child.id === childAsset.id).map((q) => ({ ed, q })));
            const pids = new Set(members.map(({ ed, q }) => placementId(editKey(ed), q.occurrenceId)));
            make({
              id: `shared:${p.sharedEditId}:${alt.asset.id}`,
              kind: 'shared-edit',
              category: 'edit',
              label: `Replace shared block "${p.sharedEditId}" with ${alt.asset.id}`,
              description: `One editorial change to the explicitly shared block ${p.sharedEditId}, used in ${members.length} timelines. Substitute ${assetKey(alt.asset)} over the same frames ${inclusiveLabel(range)} (${alt.note}).`,
              covers: coversVia(pids),
              editCost: costs.sharedEdit,
              touches: [...pids],
              changes: members.map(({ ed, q }) => ({ kind: 'replace-child', editKey: editKey(ed), occurrenceId: q.occurrenceId, child: { kind: 'asset', ...alt.asset } }) as const),
              sideEffects: [`each timeline that uses ${p.sharedEditId} still needs its own fresh export`],
              prerequisites: [`clean take ${assetKey(alt.asset)} approved by ${alt.approvedBy}`],
              editKeys: [...new Set(members.map(({ ed }) => editKey(ed)))],
            });
          }
          make({
            id: `substitute:${pid}:${alt.asset.id}`,
            kind: 'substitute',
            category: 'edit',
            label: `Substitute ${alt.asset.id} in ${e.label}`,
            description: `Replace ${p.label} in ${e.label} (${step.track}, output ${inclusiveLabel(p.parentSpan)}) with ${assetKey(alt.asset)} over the same source frames ${inclusiveLabel(range)}.`,
            covers,
            editCost: costs.substitute,
            touches: [pid],
            changes: [{ kind: 'replace-child', editKey: step.editKey, occurrenceId: p.occurrenceId, child: { kind: 'asset', ...alt.asset } }],
            sideEffects: [],
            prerequisites: [`clean take ${assetKey(alt.asset)} approved by ${alt.approvedBy}`],
            editKeys: [step.editKey],
          });
        }
      }
      const handles = availableFor(ix, p);
      const slip = minimalSlip(p, childRestricted, handles, costs.maxSlipFrames);
      if (slip !== null)
        make({
          id: `slip:${pid}:${slip}`,
          kind: 'slip',
          category: 'edit',
          label: `Slip ${p.label} in ${e.label} by ${slip > 0 ? '+' : ''}${slip} frame${Math.abs(slip) === 1 ? '' : 's'}`,
          description: `Move the source range of ${p.label} by ${slip} frame${Math.abs(slip) === 1 ? '' : 's'} without changing its duration or position at output ${inclusiveLabel(p.parentSpan)}.`,
          covers,
          editCost: costs.slip,
          touches: [pid],
          changes: [{ kind: 'slip', editKey: step.editKey, occurrenceId: p.occurrenceId, by: slip }],
          sideEffects: [`shows different source frames; continuity check needed`],
          prerequisites: handles ? [`handles available in ${inclusiveLabel(handles)}`] : [],
          editKeys: [step.editKey],
        });
      const trim = edgeTrim(p, childRestricted);
      // Trims change duration, so they are offered only on delivery timelines that no other edit nests,
      // and only on tracks without transition handles (which a ripple would desynchronize).
      const nestedElsewhere = (ix.parents.get(`edit:${step.editKey}`)?.size ?? 0) > 0;
      const hasHandles = e.placements.some((q) => q.track.index === p.track.index && q.occurrenceId.includes('+'));
      if (trim && !nestedElsewhere && !hasHandles)
        make({
          id: `trim:${pid}:${trim.head}:${trim.tail}`,
          kind: 'trim',
          category: 'edit',
          label: `Trim ${trim.head || trim.tail} frame${(trim.head || trim.tail) === 1 ? '' : 's'} from the ${trim.head ? 'head' : 'tail'} of ${p.label}`,
          description: `Shorten ${p.label} in ${e.label} and ripple later clips on ${step.track}. Delivery duration changes.`,
          covers,
          editCost: costs.trim,
          touches: [pid],
          changes: [{ kind: 'trim', editKey: step.editKey, occurrenceId: p.occurrenceId, head: trim.head, tail: trim.tail }],
          sideEffects: [`duration of ${e.label} shrinks by ${trim.head + trim.tail} frames; other tracks are not rippled`],
          prerequisites: [],
          editKeys: [step.editKey],
        });
      if (isLeaf && p.mapping.kind === 'unknown') unsupported.push(`${pid}: unsupported time mapping, no automatic repair offered`);
    });
  }
  if ((opts.mode ?? 'preserve-launch') === 'allow-rescheduling') {
    for (const d of c.deliveries) {
      if (locked.has(d.id) || !d.latestPublishAt || a.deliveries.find(x => x.delivery.id === d.id)?.published) continue;
      const mine = reqs.filter((f) => f.deliveryId === d.id);
      if (!mine.length) continue;
      const lifts = mine.map((f) => c.restrictions.find((r) => r.id === f.restrictionId)!).map((r) => r.before);
      if (lifts.some((l) => !l)) continue;
      // Round up to a whole second so the stored ISO time can never fall before the lift.
      const target = Math.ceil(Math.max(...lifts.map((l) => parseInstant(l!))) / 1000) * 1000;
      if (target > parseInstant(d.latestPublishAt)) continue;
      const iso = toIsoInZone(target, d.zone);
      // The new time must not bring any other restriction on this delivery's footage into force.
      const da = a.deliveries.find((x) => x.delivery.id === d.id)!;
      const touching = new Set([...da.violations, ...da.outsidePolicy].map((f) => f.restrictionId));
      if (c.restrictions.some((r) => touching.has(r.id) && policyApplies(r, d, iso).applies)) continue;
      make({
        id: `reschedule:${d.id}`,
        kind: 'reschedule',
        category: 'schedule',
        label: `Delay ${d.label} to ${iso.slice(11, 16)} ${d.zone}`,
        description: `Publish ${d.label} at the lift time ${iso} instead of ${d.publishAt}. The footage is unchanged.`,
        covers: mine.map((f) => f.id),
        editCost: costs.reschedule,
        touches: [`schedule:${d.id}`],
        changes: [{ kind: 'reschedule', deliveryId: d.id, publishAt: iso }],
        sideEffects: ['changes the publication constraint, not the footage'],
        prerequisites: [`latest allowed publish time ${d.latestPublishAt}`],
        editKeys: [],
      });
    }
  }
  return { candidates: [...out.values()].sort((x, y) => x.id.localeCompare(y.id)), unsupported };
}

function childHitSpans(ix: CampaignIndex, c: Campaign, k: string): Span[] {
  return union(c.restrictions.flatMap((r) => traceEdit(ix, r, k).map((h) => h.span)));
}

function availableFor(ix: CampaignIndex, p: Placement): Span | null {
  const r = ix.resolve(p.child);
  if (r.kind === 'asset') return r.asset.available;
  if (r.kind === 'edit') return { start: 0, end: r.edit.duration };
  return null;
}

/** Smallest |delta| <= max that moves the child range off every restricted span and stays inside handles. */
export function minimalSlip(p: Placement, restricted: readonly Span[], handles: Span | null, max: number): number | null {
  if (p.mapping.kind !== 'linear' && p.mapping.kind !== 'reverse') return null;
  if (p.mapping.kind === 'linear' && p.mapping.r.num !== p.mapping.r.den) return null;
  const range = childRangeOf(p);
  if (!range || !handles) return null;
  for (let mag = 1; mag <= max; mag++)
    for (const d of [mag, -mag]) {
      const moved = { start: range.start + d, end: range.end + d };
      if (moved.start < handles.start || moved.end > handles.end) continue;
      if (restricted.every((s) => !intersect(s, moved))) return d;
    }
  return null;
}

/** If restricted child frames touch only the head or tail of the placement, the frames to trim. */
function edgeTrim(p: Placement, restricted: readonly Span[]): { head: number; tail: number } | null {
  if (p.mapping.kind !== 'linear' || p.mapping.r.num !== p.mapping.r.den) return null;
  const range = childRangeOf(p);
  if (!range) return null;
  const hits = union(restricted.map((s) => intersect(s, range)).filter((s): s is Span => !!s));
  if (hits.length !== 1) return null;
  const h = hits[0]!;
  if (h.start === range.start && h.end < range.end) return { head: h.end - range.start, tail: 0 };
  if (h.end === range.end && h.start > range.start) return { head: 0, tail: range.end - h.start };
  return null;
}

/** Apply changes to an immutable copy. Changed edits and all their ancestors get new derived revisions. */
export function applyChanges(c: Campaign, changes: readonly EditChange[]): Campaign {
  const edits = new Map(c.edits.map((e) => [editKey(e), e] as const));
  const maxRev = new Map<string, number>();
  for (const e of c.edits) maxRev.set(e.id, Math.max(maxRev.get(e.id) ?? 0, e.revision));
  const replaced = new Map<string, string>(); // old key -> new key
  const bump = (e: EditRevision, change: string, placements: Placement[], duration = e.duration): EditRevision => {
    const rev = (maxRev.get(e.id) ?? e.revision) + 1;
    maxRev.set(e.id, rev);
    const ne: EditRevision = { ...e, revision: rev, placements, duration, origin: 'derived', derivedFrom: { id: e.id, revision: e.revision, change }, warnings: [] };
    return ne;
  };
  let deliveries = [...c.deliveries];
  const direct = new Map<string, EditChange[]>();
  for (const ch of changes) {
    if (ch.kind === 'reschedule') {
      deliveries = deliveries.map((d) => (d.id === ch.deliveryId ? { ...d, publishAt: ch.publishAt } : d));
      continue;
    }
    const list = direct.get(ch.editKey) ?? [];
    list.push(ch);
    direct.set(ch.editKey, list);
  }
  const fresh = new Set<string>();
  for (const [k, list] of direct) {
    const cur = edits.get(replaced.get(k) ?? k);
    if (!cur) throw new Error(`Cannot change missing edit ${k}`);
    let ps = [...cur.placements];
    let duration = cur.duration;
    const notes: string[] = [];
    for (const ch of list) {
      if (ch.kind === 'reschedule') continue;
      const i = ps.findIndex((p) => p.occurrenceId === ch.occurrenceId);
      if (i < 0) throw new Error(`No placement ${ch.occurrenceId} in ${k}`);
      const p = ps[i]!;
      if (ch.kind === 'replace-child') {
        ps[i] = { ...p, child: ch.child, label: `${p.label} → ${ch.child.kind === 'asset' ? ch.child.id : 'replacement'}` };
        notes.push(`replace ${p.occurrenceId}`);
      } else if (ch.kind === 'slip') {
        // Move the placement and any transition handles that belong to it.
        ps = ps.map((q) => (q.occurrenceId === p.occurrenceId || q.occurrenceId.startsWith(`${p.occurrenceId}+`) ? { ...q, mapping: slipMapping(q.mapping, ch.by) } : q));
        notes.push(`slip ${p.occurrenceId} ${ch.by}`);
      } else {
        const cut = ch.head + ch.tail;
        const oldEnd = p.parentSpan.end;
        ps[i] = { ...p, parentSpan: { start: p.parentSpan.start, end: p.parentSpan.end - cut }, mapping: slipMapping(p.mapping, ch.head) };
        ps = ps.map((q, j) => (j !== i && q.track.index === p.track.index && q.parentSpan.start >= oldEnd ? { ...q, parentSpan: { start: q.parentSpan.start - cut, end: q.parentSpan.end - cut } } : q));
        // Preserve trailing gaps: the edit shrinks by the trimmed frames, never below its last placement.
        duration = Math.max(0, cur.duration - cut, ...ps.map((q) => q.parentSpan.end));
        notes.push(`trim ${p.occurrenceId} ${ch.head}+${ch.tail}`);
      }
    }
    const ne = bump(cur, notes.join(', '), ps, duration);
    edits.set(editKey(ne), ne);
    replaced.set(k, editKey(ne));
    fresh.add(editKey(ne));
  }
  const splitKey = (nk: string) => ({ id: nk.slice(0, nk.lastIndexOf('@')), revision: Number(nk.slice(nk.lastIndexOf('@') + 1)) });
  // Propagate new revisions to every ancestor until no references to replaced keys remain.
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of [...edits.values()]) {
      const k = editKey(e);
      if (replaced.has(k)) continue;
      let touched = false;
      const ps = e.placements.map((p): Placement => {
        if (p.child.kind === 'edit') {
          const nk = replaced.get(editKey(p.child));
          if (nk) {
            touched = true;
            return { ...p, child: { kind: 'edit', ...splitKey(nk) } };
          }
        }
        if (p.child.kind === 'artifact') {
          const sha = p.child.sha256;
          const m = c.manifests.find((x) => x.sha256 === sha);
          const nk = m ? replaced.get(editKey(m.edit)) : undefined;
          if (nk) {
            touched = true;
            // Re-conform to the corrected parent timeline: the old render is stale and must be re-exported.
            return { ...p, child: { kind: 'edit', ...splitKey(nk) }, note: `re-conformed from render ${m!.artifactId} to ${nk}` };
          }
        }
        return p;
      });
      if (!touched) continue;
      changed = true;
      if (fresh.has(k)) edits.set(k, { ...e, placements: ps });
      else {
        const ne = bump(e, 'references a corrected child revision', ps);
        edits.set(editKey(ne), ne);
        replaced.set(k, editKey(ne));
        fresh.add(editKey(ne));
      }
    }
  }
  deliveries = deliveries.map((d) => {
    const nk = replaced.get(editKey(d.edit));
    if (!nk) return d;
    const { render: _r, ...rest } = d;
    return { ...rest, edit: splitKey(nk) };
  });
  return { ...c, edits: [...edits.values()], deliveries };
}

function slipMapping(m: Mapping, by: number): Mapping {
  switch (m.kind) {
    case 'linear':
      return { kind: 'linear', s0: add(m.s0, rat(by)), r: m.r };
    case 'reverse':
      return { kind: 'reverse', end: m.end + by };
    case 'freeze':
      return { kind: 'freeze', frame: m.frame + by };
    default:
      return m;
  }
}

const COST_FIELDS = ['sharedEdit', 'substitute', 'slip', 'trim', 'reschedule', 'reExport', 'review', 'maxSlipFrames'] as const;

/** The solver's bounds assume finite, non-negative costs, so the merged model is checked before solving. */
function assertCostModel(m: CostModel): void {
  for (const k of COST_FIELDS) {
    const v = m[k];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new RangeError(`Cost "${k}" must be a finite number >= 0, got ${String(v)}`);
  }
}

export function planRepairs(c: Campaign, opts: PlanOptions = {}, before?: CampaignAnalysis): RepairPlan {
  const costModel: CostModel = { ...c.costModel, ...opts.costs };
  assertCostModel(costModel);
  const a = before ?? analyzeCampaign(c);
  const mode = opts.mode ?? 'preserve-launch';
  const reqs = requirementsOf(a);
  const { candidates, unsupported } = generateCandidates(c, a, opts);
  const solveOpts = { reExportWeight: costModel.reExport, reviewWeight: costModel.review, method: opts.method ?? 'auto', ...(opts.timeBudgetMs ? { timeBudgetMs: opts.timeBudgetMs } : {}), ...(opts.nodeLimit ? { nodeLimit: opts.nodeLimit } : {}) } as const;
  const solve = solveCover(reqs.map((r) => r.id), candidates, solveOpts);
  const chosen = candidates.filter((x) => solve.chosen.includes(x.id));
  const plan: RepairPlan = {
    inputDigest: digestOf({ campaign: campaignDigest(c), opts }),
    mode,
    costModel,
    requirements: reqs.map((f) => ({ id: f.id, deliveryId: f.deliveryId, label: `${f.deliveryId} output ${f.outputSpans.map(inclusiveLabel).join(', ')}` })),
    candidates,
    solve,
    chosen,
    editCost: chosen.reduce((n, x) => n + x.editCost, 0),
    reExports: [...new Set(chosen.flatMap((x) => x.reExports))].sort(),
    reviews: [...new Set(chosen.flatMap((x) => x.reviews))].sort(),
    unsupported,
  };
  if (!chosen.length) return plan;
  const sandbox = applyChanges(c, chosen.flatMap((x) => x.changes));
  const after = analyzeCampaign(sandbox);
  const holds = after.deliveries.filter((d) => d.violations.length).map((d) => d.delivery.id);
  // A violation is new if its (delivery, restriction, path) did not exist before, even on a delivery already held.
  const keyOf = (f: Finding) => `${f.deliveryId}|${f.restrictionId}|${f.path.map((s) => `${s.editKey.split('@')[0]}/${s.occurrenceId}`).join('>')}`;
  const beforeKeys = new Set(reqs.map(keyOf));
  const newViolations = [...new Set(after.deliveries.flatMap((d) => d.violations).filter((f) => !beforeKeys.has(keyOf(f))).map((f) => f.deliveryId))];
  const residual = after.deliveries.filter((d) => d.status === 'review-required').map((d) => `${d.delivery.id}: ${d.headline}`);
  // Runner-up: best plan that avoids at least one chosen candidate.
  let runnerUp: RepairPlan['runnerUp'];
  for (const x of chosen) {
    const alt = solveCover(reqs.map((r) => r.id), candidates.filter((y) => y.id !== x.id), solveOpts);
    if (alt.status === 'infeasible') continue;
    if (!runnerUp || alt.cost < runnerUp.cost) {
      const altChosen = candidates.filter((y) => alt.chosen.includes(y.id));
      runnerUp = {
        chosen: altChosen,
        cost: alt.cost,
        why: `Without "${x.label}" the best plan is ${altChosen.map((y) => `${y.label} (${y.editCost})`).join(' + ')} = ${alt.cost} versus ${solve.cost}.`,
      };
    }
  }
  return { ...plan, after: { holds, newViolations, residual, analysis: after, campaign: sandbox }, ...(runnerUp ? { runnerUp } : {}) };
}

export { planCost };
