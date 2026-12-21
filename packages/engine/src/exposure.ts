import type { CampaignIndex, LineageIssue } from './graph.ts';
import { assetKey, editKey, type Certainty, type EditRevision, type Placement, type Restriction } from './model.ts';
import { childFrameAt, childRangeOf, describeMapping, mapChildSpanToParent } from './mapping.ts';
import { type Span, intersect, subtract, union, contains } from './interval.ts';
import { digestOf } from './hash.ts';

export interface PathStep {
  readonly editKey: string;
  readonly occurrenceId: string;
  readonly label: string;
  readonly track: string;
  readonly parentSpan: Span;
  readonly mapping: string;
  readonly sharedEditId?: string;
  /** Set when this step enters a re-imported render. */
  readonly viaArtifact?: { readonly artifactId: string; readonly sha256: string };
  /** Set by resolveFrame: the frame in this edit and the child frame it samples. */
  readonly outFrame?: number;
  readonly childFrame?: number;
}

export interface Hit {
  readonly path: readonly PathStep[];
  /** Output frames in the coordinates of the edit the hit was computed for. */
  readonly span: Span;
  readonly certainty: Certainty;
  readonly notes: readonly string[];
}

export interface ReviewHit {
  readonly path: readonly PathStep[];
  readonly span: Span;
  readonly issue: LineageIssue;
}

const rank: Record<Certainty, number> = { exact: 0, occluded: 1, uncertain: 2 };
export const worst = (a: Certainty, b: Certainty): Certainty => (rank[a] >= rank[b] ? a : b);

function step(e: EditRevision, p: Placement, via?: PathStep['viaArtifact']): PathStep {
  return {
    editKey: editKey(e),
    occurrenceId: p.occurrenceId,
    label: p.label,
    track: p.track.name,
    parentSpan: p.parentSpan,
    mapping: describeMapping(p.mapping),
    ...(p.sharedEditId ? { sharedEditId: p.sharedEditId } : {}),
    ...(via ? { viaArtifact: via } : {}),
  };
}

const relevant = (p: Placement, r: Restriction): boolean =>
  p.enabled && (r.media === 'any' || p.track.kind === ((r.media ?? 'picture') === 'picture' ? 'video' : 'audio'));

/**
 * Optional cache keyed by the deep digest of an edit and the restriction digest.
 * Unchanged branches reuse results when another branch is edited.
 */
export class ExposureCache {
  readonly hits = new Map<string, Hit[]>();
  readonly restrictionDigests = new WeakMap<Restriction, string>();
  stats = { hits: 0, misses: 0 };
}

/**
 * Per-index memo of finished traces, keyed by the restriction object. An index never changes after
 * construction, so the hits of one edit under one restriction are computed once and shared by every
 * delivery that nests that edit, instead of once per delivery.
 */
const traceMemo = new WeakMap<CampaignIndex, WeakMap<Restriction, Map<string, Hit[]>>>();
function memoFor(ix: CampaignIndex, r: Restriction): Map<string, Hit[]> {
  let byRestriction = traceMemo.get(ix);
  if (!byRestriction) traceMemo.set(ix, (byRestriction = new WeakMap()));
  let memo = byRestriction.get(r);
  if (!memo) byRestriction.set(r, (memo = new Map()));
  return memo;
}

/** All exposures of `r` inside edit `k`, in k's output coordinates. Cycles are skipped and reported by the index. */
export function traceEdit(ix: CampaignIndex, r: Restriction, k: string, cache?: ExposureCache, memo = memoFor(ix, r), active = new Set<string>()): Hit[] {
  const done = memo.get(k);
  if (done) return done;
  const e = ix.edit(k);
  if (!e || active.has(k)) return [];
  let rd = cache?.restrictionDigests.get(r);
  if (cache && !rd) cache.restrictionDigests.set(r, (rd = digestOf(r)));
  const cacheKey = cache ? `${ix.deepDigest(k)}|${rd}` : '';
  if (cache) {
    const c = cache.hits.get(cacheKey);
    if (c) {
      cache.stats.hits++;
      memo.set(k, c);
      return c;
    }
    cache.stats.misses++;
  }
  active.add(k);
  const target = assetKey(r.asset);
  const raw: { hit: Hit; placement: Placement }[] = [];
  for (const p of e.placements) {
    if (!relevant(p, r)) continue;
    const res = ix.resolve(p.child);
    if (res.kind === 'asset') {
      if (assetKey(res.asset) === target) {
        const s = mapChildSpanToParent(p, r.span);
        if (s)
          raw.push({
            placement: p,
            hit: { path: [step(e, p)], span: s, certainty: p.mapping.kind === 'unknown' ? 'uncertain' : p.certainty, notes: p.mapping.kind === 'unknown' ? [p.mapping.reason] : [] },
          });
      } else if (res.asset.id === r.asset.id) {
        // Same asset, different media revision: frame correspondence is not established.
        const range = childRangeOf(p);
        if (!range || intersect(range, r.span))
          raw.push({
            placement: p,
            hit: { path: [step(e, p)], span: p.parentSpan, certainty: 'uncertain', notes: [`uses ${assetKey(res.asset)}, restriction names ${target}`] },
          });
      }
    } else if (res.kind === 'edit') {
      const via = res.viaArtifact ? { artifactId: res.viaArtifact.artifactId, sha256: res.viaArtifact.sha256 } : undefined;
      for (const ch of traceEdit(ix, r, editKey(res.edit), cache, memo, active)) {
        const s = mapChildSpanToParent(p, ch.span);
        if (!s) continue;
        raw.push({
          placement: p,
          hit: {
            path: [step(e, p, via), ...ch.path],
            span: s,
            certainty: worst(worst(ch.certainty, p.certainty), p.mapping.kind === 'unknown' ? 'uncertain' : 'exact'),
            notes: ch.notes,
          },
        });
      }
    }
  }
  active.delete(k);
  const out = raw.flatMap(({ hit, placement }) => applyOcclusion(ix, e, placement, hit));
  memo.set(k, out);
  if (cache) cache.hits.set(cacheKey, out);
  return out;
}

/** Output frames of edit k where some enabled video layer renders anything. Transparent gaps are excluded. */
const coverageMemo = new WeakMap<CampaignIndex, Map<string, Span[]>>();
export function coverage(ix: CampaignIndex, k: string, memo?: Map<string, Span[]>, active = new Set<string>()): Span[] {
  if (!memo) {
    memo = coverageMemo.get(ix);
    if (!memo) coverageMemo.set(ix, (memo = new Map()));
  }
  const done = memo.get(k);
  if (done) return done;
  const e = ix.edit(k);
  if (!e || active.has(k)) return [];
  active.add(k);
  const spans: Span[] = [];
  for (const q of e.placements) {
    if (!q.enabled || q.track.kind !== 'video') continue;
    const res = ix.resolve(q.child);
    if (res.kind === 'edit') {
      for (const c of coverage(ix, editKey(res.edit), memo, active)) {
        const s = mapChildSpanToParent(q, c);
        if (s) spans.push(s);
      }
    } else spans.push(q.parentSpan); // assets and unresolved media are treated as opaque
  }
  active.delete(k);
  const out = union(spans);
  memo.set(k, out);
  return out;
}

/** Split a hit where a higher enabled video track renders over it. Covered frames become 'occluded', never clean. */
function applyOcclusion(ix: CampaignIndex, e: EditRevision, p: Placement, h: Hit): Hit[] {
  if (p.track.kind !== 'video') return [h];
  const covers = union(
    e.placements
      .filter((q) => q.enabled && q.track.kind === 'video' && q.track.index > p.track.index)
      .flatMap((q) => {
        const res = ix.resolve(q.child);
        if (res.kind !== 'edit') return [q.parentSpan];
        return coverage(ix, editKey(res.edit)).map((c) => mapChildSpanToParent(q, c)).filter((s): s is Span => !!s);
      })
      .map((s) => intersect(s, h.span))
      .filter((s): s is Span => !!s),
  );
  if (!covers.length) return [h];
  let visible: Span[] = [h.span];
  for (const c of covers) visible = visible.flatMap((v) => subtract(v, c));
  return [
    ...visible.map((span) => ({ ...h, span })),
    ...covers.map((span) => ({ ...h, span, certainty: worst(h.certainty, 'occluded'), notes: [...h.notes, 'covered by a higher video track'] })),
  ];
}

const reviewMemo = new WeakMap<CampaignIndex, Map<string, ReviewHit[]>>();
function reviewMemoFor(ix: CampaignIndex): Map<string, ReviewHit[]> {
  let memo = reviewMemo.get(ix);
  if (!memo) reviewMemo.set(ix, (memo = new Map()));
  return memo;
}

/** Unresolved identities and broken lineage anywhere under edit k, mapped to k's output frames. Shared per index like traces. */
export function reviewItems(ix: CampaignIndex, k: string, memo = reviewMemoFor(ix), active = new Set<string>()): ReviewHit[] {
  const done = memo.get(k);
  if (done) return done;
  const e = ix.edit(k);
  if (!e || active.has(k)) return [];
  active.add(k);
  const out: ReviewHit[] = [];
  const audioMatters = ix.campaign.restrictions.some((r) => r.media && r.media !== 'picture');
  for (const p of e.placements) {
    if (!p.enabled) continue;
    if (p.track.kind === 'audio' && !audioMatters) continue;
    const res = ix.resolve(p.child);
    if (res.kind === 'missing') out.push({ path: [step(e, p)], span: p.parentSpan, issue: res.issue });
    else if (res.kind === 'edit') {
      const via = res.viaArtifact ? { artifactId: res.viaArtifact.artifactId, sha256: res.viaArtifact.sha256 } : undefined;
      for (const ch of reviewItems(ix, editKey(res.edit), memo, active)) {
        const s = mapChildSpanToParent(p, ch.span);
        if (s) out.push({ path: [step(e, p, via), ...ch.path], span: s, issue: ch.issue });
      }
    }
  }
  if (ix.isCyclic(k)) out.push({ path: [], span: { start: 0, end: e.duration }, issue: { code: 'lineage-cycle', subject: k, message: `${k} is part of a composition cycle` } });
  active.delete(k);
  memo.set(k, out);
  return out;
}

export type FrameTrace =
  | { readonly kind: 'asset'; readonly asset: string; readonly frame: number; readonly path: readonly PathStep[] }
  | { readonly kind: 'gap'; readonly path: readonly PathStep[] }
  | { readonly kind: 'unknown'; readonly reason: string; readonly path: readonly PathStep[] };

/** What the top-most enabled video layer shows at output frame `f` of edit k, followed to the camera frame. Transparent nested regions fall through to lower layers. */
export function resolveFrame(ix: CampaignIndex, k: string, f: number, depth = 0): FrameTrace {
  const e = ix.edit(k);
  if (!e) return { kind: 'unknown', reason: `edit ${k} missing`, path: [] };
  if (depth > 64) return { kind: 'unknown', reason: 'nesting too deep', path: [] };
  const layers = e.placements
    .filter((p) => p.enabled && p.track.kind === 'video' && contains(p.parentSpan, f))
    .sort((a, b) => b.track.index - a.track.index);
  for (const top of layers) {
    const local = childFrameAt(top.mapping, f - top.parentSpan.start);
    const res = ix.resolve(top.child);
    const via = res.kind === 'edit' && res.viaArtifact ? { artifactId: res.viaArtifact.artifactId, sha256: res.viaArtifact.sha256 } : undefined;
    const here: PathStep = { ...step(e, top, via), outFrame: f, ...(local !== null ? { childFrame: local } : {}) };
    if (local === null) return { kind: 'unknown', reason: describeMapping(top.mapping), path: [here] };
    if (res.kind === 'asset') return { kind: 'asset', asset: assetKey(res.asset), frame: local, path: [here] };
    if (res.kind === 'missing') return { kind: 'unknown', reason: res.issue.message, path: [here] };
    const inner = resolveFrame(ix, editKey(res.edit), local, depth + 1);
    if (inner.kind === 'gap') continue;
    return { ...inner, path: [here, ...inner.path] } as FrameTrace;
  }
  return { kind: 'gap', path: [] };
}
