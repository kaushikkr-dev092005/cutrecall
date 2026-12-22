/**
 * CutRecall backend service. Pure analysis comes from the engine; this layer adds tenant storage,
 * optimistic concurrency, Jira writes with an idempotency ledger, and Teamwork Graph reconciliation.
 * Every consequential write revalidates the analysis server-side against the stored revision.
 */
import {
  analyzeCampaign,
  compareHandoff,
  projectLinks,
  type Handoff,
  buildEvidence,
  chainEvent,
  campaignDigest as digestCampaign,
  digestOf,
  decideWrite,
  planRepairs,
  proposeIncident,
  reconcileGraph,
  inclusiveLabel,
  pathSummary,
  releaseGate,
  clearanceByIssue,
  clearanceOf,
  draftRestriction,
  type GateDecision,
  type RestrictionDraft,
  type DraftSource,
  type AuditEvent,
  type Campaign,
  type GraphDelta,
  type IncidentProposal,
  type LedgerEntry,
  type MediaReport,
  type PlanOptions,
  type WorkLink,
} from '../packages/engine/src/index.ts';
import { ConflictError, UserError, type ConfluencePort, type Ctx, type GraphPort, type JiraPort, type Kv } from './ports.ts';
import { withoutSimulation, parseInstant, pictureDigest, type Approval, type CampaignAnalysis } from '../packages/engine/src/index.ts';

import { visibleSource, visibleIssue, requireSources } from './access.ts';
import { acquireLock, releaseLock, stillHeld } from './locks.ts';
import { policyReviewFor } from './policy.ts';
import { withPolicyReview, type PolicyDependent } from '../packages/engine/src/index.ts';

const MAX_CHUNK = 180_000;

interface Head {
  readonly revision: number;
  readonly digest: string;
  readonly chunks: number;
  readonly reports: readonly string[];
  readonly savedAt: string;
  readonly savedBy: string;
}

export interface Deps {
  readonly kv: Kv;
  readonly jira?: JiraPort;
  readonly graph?: GraphPort;
  /** Optional. Absent or unscoped means "Confluence not connected"; Jira-only installations never need it. */
  readonly confluence?: ConfluencePort;
}

/**
 * Upper bounds for one saved campaign, so a save and the analyses it triggers (validation, approval binding,
 * Release clearance) fit one 25 s invocation. CutRecall's own limits, not platform storage limits. The bundled
 * samples use a small fraction of each (at most 9 placements per edit, 480 frames per report, 12 reports).
 * Analysis cost grows with products of these, so two totals bound the work itself. Measured locally
 * (Node 22, one analysis): about 25 µs per restriction × reachable placement of a delivery's timeline, and
 * about 0.2 µs per frame of a delivery's timeline when a decoded report is compared. At the limits below
 * that is roughly 1.5 s and 0.2 s per analysis.
 */
const LIMITS = {
  assets: 5000, edits: 2000, placementsPerEdit: 5000, placements: 50_000, editFrames: 216_000,
  deliveries: 500, restrictions: 1000, alternates: 1000, manifests: 2000, manifestLinks: 1000,
  mediaReports: 500, reportFrames: 216_000, reportHashes: 2_000_000, regions: 64, approvals: 2000,
  listItems: 1000, text: 500, maxCost: 1_000_000, maxSlipFrames: 1000,
  /** Restrictions × placements reachable from every delivery's timeline (nested timelines included). */
  traceWork: 60_000,
  /** Frames across every delivery's timeline, each walked when its render is compared frame by frame. */
  deliveryFrames: 1_000_000,
} as const;

/** Estimate the analysis work a campaign implies before running it. Assumes the shapes were validated. */
function analysisWork(c: Campaign) {
  const edits = new Map(c.edits.map(e => [`${e.id}@${e.revision}`, e]));
  const memo = new Map<string, number>();
  const reach = (k: string, path: Set<string>): number => {
    const known = memo.get(k);
    if (known !== undefined) return known;
    const e = edits.get(k);
    if (!e || path.has(k)) return 0;
    path.add(k);
    let n = e.placements.length;
    for (const p of e.placements) if (p.child.kind === 'edit') n += reach(`${p.child.id}@${p.child.revision}`, path);
    path.delete(k);
    memo.set(k, n);
    return n;
  };
  let placements = 0, frames = 0;
  for (const d of c.deliveries) {
    const k = `${d.edit.id}@${d.edit.revision}`;
    placements += reach(k, new Set());
    frames += edits.get(k)?.duration ?? 0;
  }
  return { trace: placements * Math.max(1, c.restrictions.length), frames };
}

const COST_KEYS = ['sharedEdit', 'substitute', 'slip', 'trim', 'reschedule', 'reExport', 'review', 'maxSlipFrames'] as const;
type Obj = Record<string, unknown>;
const refuse = (field: string, problem: string): never => { throw new UserError(`${field} ${problem}`); };
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
function objectAt(field: string, v: unknown): Obj {
  return isObj(v) ? v : refuse(field, 'must be an object');
}
function listAt(field: string, v: unknown, max: number, optional = false): readonly unknown[] {
  if (v === undefined && optional) return [];
  if (!Array.isArray(v)) return refuse(field, 'must be an array');
  if (v.length > max) refuse(field, `has ${v.length} entries; the limit is ${max}`);
  return v;
}
function wholeAt(field: string, v: unknown, min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) return refuse(field, 'must be a safe whole number');
  if (v < min || v > max) refuse(field, `must be between ${min} and ${max}`);
  return v;
}
function textAt(field: string, v: unknown, optional = false, max: number = LIMITS.text): void {
  if (v === undefined && optional) return;
  if (typeof v !== 'string' || !v.length || v.length > max) refuse(field, `must be text of 1-${max} characters`);
}
function instantAt(field: string, v: unknown, optional = false): void {
  if (v === undefined && optional) return;
  if (typeof v !== 'string') refuse(field, 'must be an ISO 8601 instant with an offset, such as 2026-12-20T17:30:00+05:30');
  try { parseInstant(v as string); } catch { refuse(field, `is not a valid instant with an offset: "${String(v).slice(0, 40)}"`); }
}
function zoneAt(field: string, v: unknown): void {
  textAt(field, v, false, 64);
  try { new Intl.DateTimeFormat('en-GB', { timeZone: v as string }); } catch { refuse(field, `is not a known time zone: "${String(v)}"`); }
}
function spanAt(field: string, v: unknown, nonEmpty: boolean): void {
  const x = objectAt(field, v);
  const start = wholeAt(`${field}.start`, x['start']);
  const end = wholeAt(`${field}.end`, x['end']);
  if (nonEmpty ? end <= start : end < start) refuse(field, nonEmpty ? 'must cover at least one frame (start < end)' : 'must not end before it starts');
}
function rationalAt(field: string, v: unknown, positive = false): void {
  const x = objectAt(field, v);
  const num = wholeAt(`${field}.num`, x['num']);
  const den = wholeAt(`${field}.den`, x['den']);
  if (den === 0) refuse(field, 'has a zero denominator');
  if (positive && num * den <= 0) refuse(field, 'must be greater than zero');
}
function refAt(field: string, v: unknown): void {
  const x = objectAt(field, v);
  textAt(`${field}.id`, x['id'], false, 128);
  wholeAt(`${field}.revision`, x['revision'], 0);
}
const sha = (field: string, v: unknown, optional = false) => {
  if (v === undefined && optional) return;
  if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) refuse(field, 'must be a SHA-256 of 64 lowercase hex characters');
};

/** Cost weights from a saved campaign or a dry-run request. A negative weight would let the solver report a false optimum. */
function costsAt(field: string, v: unknown, partial: boolean): void {
  const x = objectAt(field, v);
  for (const k of COST_KEYS) {
    const n = x[k];
    if (n === undefined && partial) continue;
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) refuse(`${field}.${k}`, 'must be a finite number of 0 or more');
    if (k === 'maxSlipFrames') wholeAt(`${field}.${k}`, n, 0, LIMITS.maxSlipFrames);
    else if ((n as number) > LIMITS.maxCost) refuse(`${field}.${k}`, `must be at most ${LIMITS.maxCost}`);
  }
}

/** Dry-run options come from the browser. Bound them before the solver runs. */
function planOptionsOf(o: unknown): PlanOptions {
  if (o === undefined || o === null) return {};
  const x = objectAt('planOptions', o);
  if (x['costs'] !== undefined) costsAt('planOptions.costs', x['costs'], true);
  if (x['mode'] !== undefined && x['mode'] !== 'preserve-launch' && x['mode'] !== 'allow-rescheduling') refuse('planOptions.mode', 'must be preserve-launch or allow-rescheduling');
  if (x['method'] !== undefined && !['auto', 'exact', 'greedy'].includes(x['method'] as string)) refuse('planOptions.method', 'must be auto, exact or greedy');
  for (const k of ['locked', 'excluded'] as const) for (const [i, id] of listAt(`planOptions.${k}`, x[k], LIMITS.listItems, true).entries()) textAt(`planOptions.${k}[${i}]`, id, false, 128);
  if (x['timeBudgetMs'] !== undefined) wholeAt('planOptions.timeBudgetMs', x['timeBudgetMs'], 1, 10_000);
  if (x['nodeLimit'] !== undefined) wholeAt('planOptions.nodeLimit', x['nodeLimit'], 1, 1_000_000);
  return x as PlanOptions;
}

function placementAt(field: string, v: unknown): void {
  const p = objectAt(field, v);
  textAt(`${field}.occurrenceId`, p['occurrenceId'], false, 256);
  spanAt(`${field}.parentSpan`, p['parentSpan'], false);
  const child = objectAt(`${field}.child`, p['child']);
  if (child['kind'] === 'asset' || child['kind'] === 'edit') refAt(`${field}.child`, child);
  else if (child['kind'] === 'artifact') sha(`${field}.child.sha256`, child['sha256']);
  else if (child['kind'] === 'unresolved') textAt(`${field}.child.ref`, child['ref'], false, 2000);
  else refuse(`${field}.child.kind`, 'must be asset, edit, artifact or unresolved');
  const m = objectAt(`${field}.mapping`, p['mapping']);
  if (m['kind'] === 'linear') {
    rationalAt(`${field}.mapping.s0`, m['s0']);
    rationalAt(`${field}.mapping.r`, m['r'], true);
  } else if (m['kind'] === 'reverse') wholeAt(`${field}.mapping.end`, m['end']);
  else if (m['kind'] === 'freeze') wholeAt(`${field}.mapping.frame`, m['frame']);
  else if (m['kind'] === 'unknown') {
    if (m['childRange'] !== undefined) spanAt(`${field}.mapping.childRange`, m['childRange'], false);
  } else refuse(`${field}.mapping.kind`, 'must be linear, reverse, freeze or unknown');
  const track = objectAt(`${field}.track`, p['track']);
  wholeAt(`${field}.track.index`, track['index']);
  if (typeof p['enabled'] !== 'boolean') refuse(`${field}.enabled`, 'must be true or false');
}

function deliveryAt(field: string, v: unknown, ids: Set<string>): void {
  const x = objectAt(field, v);
  textAt(`${field}.id`, x['id'], false, 128);
  if (ids.has(x['id'] as string)) refuse(`${field}.id`, `"${String(x['id'])}" is used by more than one delivery`);
  ids.add(x['id'] as string);
  refAt(`${field}.edit`, x['edit']);
  instantAt(`${field}.publishAt`, x['publishAt']);
  instantAt(`${field}.latestPublishAt`, x['latestPublishAt'], true);
  zoneAt(`${field}.zone`, x['zone']);
  if (x['jira'] !== undefined) {
    const j = objectAt(`${field}.jira`, x['jira']);
    if (typeof j['key'] !== 'string' || !KEY.test(j['key'])) refuse(`${field}.jira.key`, 'must be a Jira key such as LIV-12');
  }
  if (x['render'] !== undefined) sha(`${field}.render.artifactSha256`, objectAt(`${field}.render`, x['render'])['artifactSha256']);
}

function reportAt(field: string, v: unknown): number {
  const r = objectAt(field, v);
  sha(`${field}.sha256`, r['sha256']);
  wholeAt(`${field}.frames`, r['frames'], 0, LIMITS.reportFrames);
  const frames = listAt(`${field}.frameHashes`, r['frameHashes'], LIMITS.reportFrames);
  for (let i = 0; i < frames.length; i++) if (typeof frames[i] !== 'string') refuse(`${field}.frameHashes[${i}]`, 'must be a hash string');
  const dhash = listAt(`${field}.dhash`, r['dhash'], LIMITS.reportFrames, true);
  const regions = listAt(`${field}.regions`, r['regions'], LIMITS.regions, true);
  const regionDhash = listAt(`${field}.regionDhash`, r['regionDhash'], LIMITS.reportFrames, true);
  let hashes = frames.length + dhash.length;
  for (let i = 0; i < regionDhash.length; i++) hashes += listAt(`${field}.regionDhash[${i}]`, regionDhash[i], Math.max(regions.length, 1)).length;
  return hashes;
}

function approvalAt(field: string, v: unknown, ids: Set<string>): void {
  const a = objectAt(field, v);
  textAt(`${field}.id`, a['id'], false, 128);
  if (ids.has(a['id'] as string)) refuse(`${field}.id`, `"${String(a['id'])}" is used by more than one approval`);
  ids.add(a['id'] as string);
  textAt(`${field}.deliveryId`, a['deliveryId'], false, 128);
  if (!['picture', 'localization', 'release'].includes(a['scope'] as string)) refuse(`${field}.scope`, 'must be picture, localization or release');
  if (a['decision'] !== 'approved' && a['decision'] !== 'rejected') refuse(`${field}.decision`, 'must be approved or rejected');
  const subject = objectAt(`${field}.subject`, a['subject']);
  for (const k of ['editKey', 'pictureDigest'] as const) textAt(`${field}.subject.${k}`, subject[k]);
  for (const k of ['artifactSha256', 'publishAt', 'findingsDigest'] as const) textAt(`${field}.subject.${k}`, subject[k], true);
  const reviewer = objectAt(`${field}.reviewer`, a['reviewer']);
  textAt(`${field}.reviewer.name`, reviewer['name'], false, 200);
  textAt(`${field}.reviewer.accountId`, reviewer['accountId'], true, 128);
  instantAt(`${field}.at`, a['at']);
}

/** Validate an untrusted campaign object at the trust boundary. Every refusal names the field. */
export function validateCampaign(c: unknown): Campaign {
  const x = c as Campaign;
  if (!x || typeof x !== 'object' || x.schema !== 'cutrecall.campaign/1') throw new UserError('Not a cutrecall.campaign/1 document');
  for (const k of ['assets', 'edits', 'deliveries', 'restrictions', 'alternates', 'manifests', 'mediaReports', 'approvals'] as const)
    if (!Array.isArray(x[k])) throw new UserError(`campaign.${k} must be an array`);
  if (typeof x.id !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(x.id)) throw new UserError('campaign.id must be 1-64 safe characters');
  if (x.edits.length > 2000 || x.deliveries.length > 500) throw new UserError('Campaign too large for one record');
  const raw = x as unknown as Obj;
  if (raw['pendingDeliveries'] !== undefined && !Array.isArray(raw['pendingDeliveries'])) refuse('campaign.pendingDeliveries', 'must be an array');
  const pending = x.pendingDeliveries ?? [];
  if (x.deliveries.length + pending.length > LIMITS.deliveries) refuse('campaign.deliveries', `and pendingDeliveries together exceed the limit of ${LIMITS.deliveries}`);
  if (typeof x.synthetic !== 'boolean') refuse('campaign.synthetic', 'must be true or false');
  zoneAt('campaign.zone', x.zone);
  instantAt('campaign.asOf', raw['asOf'], true);
  costsAt('campaign.costModel', x.costModel, false);
  listAt('campaign.assets', x.assets, LIMITS.assets).forEach((v, i) => {
    const a = objectAt(`assets[${i}]`, v);
    refAt(`assets[${i}]`, a);
    rationalAt(`assets[${i}].rate`, a['rate'], true);
    spanAt(`assets[${i}].available`, a['available'], false);
    sha(`assets[${i}].sha256`, a['sha256'], true);
  });
  let placements = 0;
  x.edits.forEach((v, i) => {
    const e = objectAt(`edits[${i}]`, v);
    refAt(`edits[${i}]`, e);
    rationalAt(`edits[${i}].rate`, e['rate'], true);
    wholeAt(`edits[${i}].duration`, e['duration'], 0, LIMITS.editFrames);
    const list = listAt(`edits[${i}].placements`, e['placements'], LIMITS.placementsPerEdit);
    placements += list.length;
    if (placements > LIMITS.placements) refuse('campaign.edits', `contain more than ${LIMITS.placements} placements in total`);
    list.forEach((p, j) => placementAt(`edits[${i}].placements[${j}]`, p));
  });
  const ids = new Set<string>();
  x.deliveries.forEach((v, i) => deliveryAt(`deliveries[${i}]`, v, ids));
  pending.forEach((v, i) => deliveryAt(`pendingDeliveries[${i}]`, v, ids));
  listAt('campaign.restrictions', x.restrictions, LIMITS.restrictions).forEach((v, i) => {
    const r = objectAt(`restrictions[${i}]`, v);
    textAt(`restrictions[${i}].id`, r['id'], false, 128);
    wholeAt(`restrictions[${i}].revision`, r['revision'], 0);
    refAt(`restrictions[${i}].asset`, r['asset']);
    spanAt(`restrictions[${i}].span`, r['span'], true);
    instantAt(`restrictions[${i}].before`, r['before'], true);
    instantAt(`restrictions[${i}].notBefore`, r['notBefore'], true);
    listAt(`restrictions[${i}].territories`, r['territories'], LIMITS.listItems, true);
    listAt(`restrictions[${i}].outlets`, r['outlets'], LIMITS.listItems, true);
  });
  listAt('campaign.alternates', x.alternates, LIMITS.alternates);
  listAt('campaign.manifests', x.manifests, LIMITS.manifests).forEach((v, i) => {
    const m = objectAt(`manifests[${i}]`, v);
    sha(`manifests[${i}].sha256`, m['sha256']);
    wholeAt(`manifests[${i}].frames`, m['frames'], 0, LIMITS.editFrames);
    refAt(`manifests[${i}].edit`, m['edit']);
    listAt(`manifests[${i}].parents`, m['parents'], LIMITS.manifestLinks);
    listAt(`manifests[${i}].sources`, m['sources'], LIMITS.manifestLinks);
  });
  let hashes = 0;
  listAt('campaign.mediaReports', x.mediaReports, LIMITS.mediaReports).forEach((v, i) => {
    hashes += reportAt(`mediaReports[${i}]`, v);
    if (hashes > LIMITS.reportHashes) refuse('campaign.mediaReports', `carry more than ${LIMITS.reportHashes} frame hashes in total`);
  });
  const approvalIds = new Set<string>();
  listAt('campaign.approvals', x.approvals, LIMITS.approvals).forEach((v, i) => approvalAt(`approvals[${i}]`, v, approvalIds));
  const work = analysisWork(x);
  if (work.trace > LIMITS.traceWork) refuse('campaign', `needs ${work.trace} restrictions × timeline placements checks; the limit is ${LIMITS.traceWork}. Split it into smaller campaigns.`);
  if (work.frames > LIMITS.deliveryFrames) refuse('campaign', `deliveries cover ${work.frames} timeline frames; the limit is ${LIMITS.deliveryFrames}. Split it into smaller campaigns.`);
  try {
    analyzeCampaign(x); // throws on cycles in IDs, duplicate occurrences, invalid instants
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(`The campaign cannot be analysed: ${(e as Error).message}`.slice(0, 300));
  }
  return x;
}

export async function loadCampaign(d: Deps, id: string): Promise<{ campaign: Campaign; revision: number; digest: string } | null> {
  const head = await d.kv.get<Head>(`campaign:${id}:head`);
  if (!head) return null;
  let text = '';
  for (let i = 0; i < head.chunks; i++) text += (await d.kv.get<string>(`campaign:${id}:r${head.revision}:c${i}`)) ?? '';
  const core = JSON.parse(text) as Omit<Campaign, 'mediaReports'>;
  const reports: MediaReport[] = [];
  for (const sha of head.reports) {
    const r = await d.kv.get<MediaReport>(`report:${sha}`);
    if (r) reports.push(r);
  }
  const campaign = { ...core, mediaReports: reports };
  if (reports.length !== head.reports.length || digestCampaign(campaign) !== head.digest) {
    throw new UserError('Saved project data is incomplete or inconsistent. Reload before making a release decision.');
  }
  return { campaign, revision: head.revision, digest: head.digest };
}

/**
 * Save a new immutable revision. The revision key is written with FAIL_IF_EXISTS semantics, so two
 * writers that both read revision n cannot both commit n+1.
 */
export async function saveCampaign(d: Deps, ctx: Ctx, input: unknown, expectedRevision: number | null, action: string): Promise<{ revision: number; digest: string }> {
  const c = validateCampaign(input);
  const head = await d.kv.get<Head>(`campaign:${c.id}:head`);
  const current = head?.revision ?? 0;
  if ((expectedRevision ?? 0) !== current) throw new ConflictError(`Campaign changed: you edited revision ${expectedRevision}, current is ${current}. Reload to see the changes.`);
  const revision = current + 1;
  const headRevision = async () => (await d.kv.get<Head>(`campaign:${c.id}:head`))?.revision ?? 0;
  // A lock left by a save that was killed may be taken over, but only while that revision is uncommitted.
  const lock = await acquireLock(d.kv, `campaign:${c.id}:r${revision}:lock`, ctx, { mayTakeOver: async () => (await headRevision()) < revision });
  if (!lock) throw new ConflictError('Another save committed this revision first. Reload and retry.');
  if ((await headRevision()) !== current) {
    await releaseLock(d.kv, lock);
    throw new ConflictError('Another save committed this revision first. Reload and retry.');
  }
  const digest = digestCampaign(c);
  try {
    const { mediaReports, ...core } = c;
    const reportIds: string[] = [];
    for (const report of mediaReports) {
      const key = `report:${report.sha256}`;
      const existing = await d.kv.get<MediaReport>(key);
      let reportId = report.sha256;
      if (!existing) await d.kv.set(key, report);
      else if (digestOf(existing) !== digestOf(report)) {
        if (existing.frames !== report.frames || digestOf(existing.frameHashes) !== digestOf(report.frameHashes)) {
          throw new UserError('The media report conflicts with the stored one for the same file (different decoded frames).');
        }
        // New crop metadata must not invalidate another campaign or a previously committed head.
        reportId += ':' + digestOf(report);
        await d.kv.set('report:' + reportId, report);
      }
      reportIds.push(reportId);
    }
    const text = JSON.stringify(core);
    const chunks = Math.max(1, Math.ceil(text.length / MAX_CHUNK));
    for (let i = 0; i < chunks; i++) await d.kv.set(`campaign:${c.id}:r${revision}:c${i}`, text.slice(i * MAX_CHUNK, (i + 1) * MAX_CHUNK));
    if (!(await stillHeld(d.kv, lock))) throw new ConflictError('This save took too long and another save took over. Reload and retry.');
    await d.kv.set(`campaign:${c.id}:head`, { revision, digest, chunks, reports: reportIds, savedAt: ctx.now(), savedBy: ctx.accountId } satisfies Head);
  } catch (error) {
    // A failed chunk must not permanently block this revision. Keep the lock if the head write actually committed.
    if ((await headRevision()) < revision) await releaseLock(d.kv, lock);
    throw error;
  }
  await d.kv.set('campaign:current', c.id); // legacy validator lookup only
  await d.kv.set(selection(ctx), c.id);
  await audit(d, ctx, c.id, action, `revision ${revision}`, head?.digest ?? '', digest);
  return { revision, digest };
}

export async function currentCampaign(d: Deps) {
  const id = await d.kv.get<string>('campaign:current');
  return id ? loadCampaign(d, id) : null;
}

export interface SavedTarget {
  campaignId: string;
  expectedRevision: number;
  digest?: string;
}

const selection = (ctx: Ctx) => `selection:${digestOf(ctx.accountId)}`;
const validId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(id);

async function authorized(d: Deps, ctx: Ctx, id: string) {
  if (!ctx.accountId || !validId(id)) throw new UserError('Select a valid campaign in CutRecall.');
  const s = await loadCampaign(d, id);
  if (s) {
    // Until a real campaign is bound to a Jira root, only its creator can open it.
    if (!s.campaign.synthetic && !s.campaign.campaignIssueKey) {
      const head = await d.kv.get<Head>(`campaign:${id}:head`);
      if (head?.savedBy !== ctx.accountId) throw new UserError('Campaign unavailable.');
    }
    await requireSources(d.jira, s.campaign);
  }
  return s;
}

export async function openCampaign(d: Deps, ctx: Ctx, openId?: string) {
  const id = openId ?? await d.kv.get<string>(selection(ctx));
  if (!id) return null;
  const s = await authorized(d, ctx, id);
  if (s && openId) await d.kv.set(selection(ctx), id);
  return s;
}

export async function requireCampaign(d: Deps, ctx: Ctx, target: SavedTarget) {
  if (!validId(target?.campaignId) || !Number.isSafeInteger(target.expectedRevision)) {
    throw new UserError('Supply the campaign ID and saved revision shown in CutRecall.');
  }
  const s = await authorized(d, ctx, target.campaignId);
  if (!s) throw new UserError('Campaign unavailable.');
  if (s.revision !== target.expectedRevision || (target.digest !== undefined && target.digest !== s.digest)) {
    throw new ConflictError('The saved campaign revision changed. Reload and review the current revision.');
  }
  return s;
}

/** How far past the counter to look for events. The counter is a hint that concurrent writers may leave behind. */
const AUDIT_SCAN = 256;
const AUDIT_ATTEMPTS = 64;

/** Last audit event: start at the counter hint and step forward while later events exist. */
async function auditTail(d: Deps, campaignId: string): Promise<{ seq: number; event?: AuditEvent }> {
  let seq = (await d.kv.get<number>(`audit:${campaignId}:seq`)) ?? 0;
  let event = seq ? await d.kv.get<AuditEvent>(`audit:${campaignId}:${seq}`) : undefined;
  for (let i = 0; i < AUDIT_SCAN; i++) {
    const next = await d.kv.get<AuditEvent>(`audit:${campaignId}:${seq + 1}`);
    if (!next) break;
    seq++;
    event = next;
  }
  return { seq, ...(event ? { event } : {}) };
}

/**
 * Append a hash-chained event. Each event key is written only if absent, so concurrent writers never
 * overwrite each other: a writer that loses a sequence number re-chains from the winner and tries the next.
 */
export async function audit(d: Deps, ctx: Ctx, campaignId: string, action: string, subject: string, priorDigest: string, newDigest: string): Promise<AuditEvent> {
  for (let attempt = 0; attempt < AUDIT_ATTEMPTS; attempt++) {
    const { event: prev } = await auditTail(d, campaignId);
    const ev = chainEvent(prev, { at: ctx.now(), actor: ctx.accountId, action, subject, priorDigest, newDigest, correlationId: ctx.correlationId });
    if (await d.kv.setIfAbsent(`audit:${campaignId}:${ev.seq}`, ev)) {
      await d.kv.set(`audit:${campaignId}:seq`, ev.seq);
      return ev;
    }
  }
  throw new ConflictError('The audit trail is busy. Retry in a moment.');
}

export async function auditTrail(d: Deps, campaignId: string, limit = 200): Promise<AuditEvent[]> {
  const n = (await auditTail(d, campaignId)).seq;
  const out: AuditEvent[] = [];
  for (let i = Math.max(1, n - limit + 1); i <= n; i++) {
    const e = await d.kv.get<AuditEvent>(`audit:${campaignId}:${i}`);
    if (e) out.push(e);
  }
  return out;
}

/** Server-side dry run. Recomputes from the stored revision; never trusts a client-supplied analysis. */
export async function previewIncident(d: Deps, ctx: Ctx, target: SavedTarget, opts: PlanOptions = {}): Promise<{ proposal: IncidentProposal; campaignId: string; campaignDigest: string; revision: number; plan: { cost: number; status: string; chosen: string[] } }> {
  const s = await requireCampaign(d, ctx, target);
  // Jira work follows real time. A saved simulation clock must not hide or invent holds.
  const live = withoutSimulation(s.campaign);
  const a = analyzeCampaign(live);
  const plan = planRepairs(live, planOptionsOf(opts), a);
  return { proposal: proposeIncident(live, a, plan, ctx.installation), campaignId: s.campaign.id, campaignDigest: s.digest, revision: s.revision, plan: { cost: plan.solve.cost, status: plan.solve.status, chosen: plan.chosen.map((x) => x.label) } };
}

export interface CommitInput extends SavedTarget {
  readonly incidentRevision: string;
  readonly projectKey: string;
  readonly issueTypeId: string;
  readonly planOptions?: PlanOptions;
  /** Person name -> Jira accountId confirmed by the producer. */
  readonly assignees?: Readonly<Record<string, string>>;
}

export interface CommitResult {
  /** 'retry': not attempted in this request (time budget spent); nothing was written for it. */
  readonly results: readonly { role: string; summary: string; outcome: 'created' | 'skipped' | 'adopted' | 'manual' | 'failed' | 'retry'; key?: string; detail: string }[];
  /** 'retry': another commit held this link, or the time budget was spent; commit again to confirm it. */
  readonly links: readonly { from: string; to: string; outcome: 'linked' | 'failed' | 'retry'; detail: string }[];
}

export interface CommitOptions {
  /** Extra token searches for an unconfirmed (pending) item, one second apart. */
  readonly searchRetries?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Milliseconds clock for the time budget. Defaults to Date.now. */
  readonly clock?: () => number;
  /** Time this request may spend before it stops starting new Jira writes. */
  readonly budgetMs?: number;
}

/** Forge stops a resolver at 25 s. Leave room for the incident record, issue records and audit. */
const COMMIT_BUDGET_MS = 20_000;
/** Do not start an item with less time left than a search and a create usually need. */
const ITEM_RESERVE_MS = 5_000;
const LINK_RESERVE_MS = 1_500;
/** Total time one request may spend waiting for Jira's search index, across all items. */
const MAX_SEARCH_WAIT_MS = 6_000;
const SEARCH_WAIT_MS = 1_000;

/**
 * Create linked Jira work after explicit confirmation. Each item has a stable idempotency key.
 * A ledger lock (set-if-absent) serializes competing commits; a pending entry is reconciled by
 * searching for its token before any new write, which covers timeouts after a successful create.
 * The request keeps to a time budget: items it cannot start in time are reported as 'retry'.
 */
export async function commitIncident(d: Deps, ctx: Ctx, input: CommitInput, opts: CommitOptions = {}): Promise<CommitResult> {
  const clock = opts.clock ?? Date.now;
  const deadline = clock() + (opts.budgetMs ?? COMMIT_BUDGET_MS);
  const left = () => deadline - clock();
  if (!d.jira) throw new UserError('Jira is not connected in this environment.');
  const jira = d.jira;
  const { proposal, campaignId, campaignDigest } = await previewIncident(d, ctx, input, input.planOptions);
  if (proposal.incidentRevision !== input.incidentRevision) throw new ConflictError('The proposed work changed since you reviewed it. Review the new dry run before confirming.');
  // One project and the selected type only; listing every project's create metadata costs hundreds of calls.
  const project = await jira.project(input.projectKey, input.issueTypeId);
  if (!project || project.key !== input.projectKey) throw new UserError(`Project ${input.projectKey} is not accessible to you.`);
  const type = project.issueTypes.find((t) => t.id === input.issueTypeId);
  if (!type) throw new UserError(`Issue type ${input.issueTypeId} is not available in ${input.projectKey}.`);
  const unsupported = type.required.filter((f) => !['summary', 'project', 'issuetype', 'reporter', 'description'].includes(f));
  if (unsupported.length) throw new UserError(`Issue type ${type.name} requires fields CutRecall does not fill: ${unsupported.join(', ')}. Choose another type.`);
  const assignments = new Map<string, string>();
  for (const { assignee } of proposal.issues) {
    if (!assignee || assignments.has(assignee.name)) continue;
    const account = input.assignees?.[assignee.name] ?? assignee.accountId;
    if (!account) continue;
    if (!type.fields.includes('assignee') || !(await jira.assignable(project.key, assignee.name)).some(x => x.accountId === account)) {
      throw new UserError('A selected user is no longer assignable. Review the project and owners before confirming.');
    }
    assignments.set(assignee.name, account);
  }
  // A restricted item must not leak through a skipped ledger entry or a retry link.
  for (const issue of proposal.issues) {
    const existing = await d.kv.get<LedgerEntry>(`ledger:${issue.idempotencyKey}`);
    if (existing?.remoteKey && !await visibleIssue(jira, existing.remoteKey)) throw new UserError('Previously created work is no longer visible. Check Jira permissions.');
  }
  await requireCampaign(d, ctx, input);
  const destinationKey = `destination:${campaignId}:${proposal.incidentRevision}`;
  const destination = digestOf([input.projectKey, input.issueTypeId]);
  if (proposal.issues.length && !await d.kv.setIfAbsent(destinationKey, destination) &&
      await d.kv.get(destinationKey) !== destination) throw new ConflictError('This recall was started with a different project or work type. Review the original destination.');
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let waited = 0;
  const results: CommitResult['results'][number][] = [];
  const keyByIssue = new Map<string, string>();
  for (const issue of proposal.issues) {
    const ledgerKey = `ledger:${issue.idempotencyKey}`;
    const entry = await d.kv.get<LedgerEntry>(ledgerKey);
    if (entry?.state === 'created' && entry.remoteKey) {
      results.push({ role: issue.role, summary: issue.summary, outcome: 'skipped', key: entry.remoteKey, detail: 'already created; not written again' });
      keyByIssue.set(issue.idempotencyKey, entry.remoteKey);
      continue;
    }
    if (left() < ITEM_RESERVE_MS) {
      // Stop before Forge stops this function mid-write. The ledger is untouched, so a retry is safe.
      results.push({ role: issue.role, summary: issue.summary, outcome: 'retry', detail: 'not attempted: this request ran out of time. Nothing was written for this item; commit again to continue.' });
      continue;
    }
    // A lock left by a commit that was killed expires; the pending entry is then reconciled by token search.
    const lock = await acquireLock(d.kv, `${ledgerKey}:lock`, ctx);
    if (!lock) {
      results.push({ role: issue.role, summary: issue.summary, outcome: 'manual', detail: 'another commit is writing this item; refresh in a moment' });
      continue;
    }
    try {
      // Re-read after taking the lock. The preceding writer may have just finished.
      const latest = await d.kv.get<LedgerEntry>(ledgerKey);
      if (latest?.state === 'created' && latest.remoteKey) {
        results.push({ role: issue.role, summary: issue.summary, outcome: 'skipped', key: latest.remoteKey, detail: 'already created; not written again' });
        keyByIssue.set(issue.idempotencyKey, latest.remoteKey);
        continue;
      }
      let matches: string[] = [];
      // Only an unconfirmed create can be hidden by indexing lag; a confirmed rejection needs one search.
      const retries = latest?.state === 'pending' ? (opts.searchRetries ?? 3) : 0;
      for (let i = 0; ; i++) {
        matches = await jira.searchToken(input.projectKey, issue.token);
        if (matches.length || i >= retries) break;
        if (waited + SEARCH_WAIT_MS > MAX_SEARCH_WAIT_MS || left() - SEARCH_WAIT_MS < ITEM_RESERVE_MS) break;
        await sleep(SEARCH_WAIT_MS);
        waited += SEARCH_WAIT_MS;
      }
      const decision = decideWrite(latest, matches);
      if (decision.kind === 'manual') {
        results.push({ role: issue.role, summary: issue.summary, outcome: 'manual', detail: decision.candidates.length ? `${decision.why}: ${decision.candidates.join(', ')}` : decision.why });
        continue;
      }
      if (decision.kind === 'adopt' || decision.kind === 'skip') {
        await d.kv.set(ledgerKey, { key: issue.idempotencyKey, state: 'created', remoteKey: decision.remoteKey, at: ctx.now(), attempts: (latest?.attempts ?? 0) + 1 } satisfies LedgerEntry);
        results.push({ role: issue.role, summary: issue.summary, outcome: decision.kind === 'adopt' ? 'adopted' : 'skipped', key: decision.remoteKey, detail: decision.why });
        keyByIssue.set(issue.idempotencyKey, decision.remoteKey);
        continue;
      }
      await d.kv.set(ledgerKey, { key: issue.idempotencyKey, state: 'pending', at: ctx.now(), attempts: (latest?.attempts ?? 0) + 1 } satisfies LedgerEntry);
      const fields: Record<string, unknown> = {
        project: { key: input.projectKey },
        issuetype: { id: input.issueTypeId },
        summary: issue.summary.length <= 250 ? issue.summary : issue.summary.slice(0, 229) + '… [' + issue.token + ']',
        description: adf(issue.description),
      };
      if (type.fields.includes('labels')) fields['labels'] = ['cutrecall', issue.token];
      const accountId = issue.assignee ? assignments.get(issue.assignee.name) : undefined;
      if (type.fields.includes('assignee')) fields['assignee'] = accountId ? { accountId } : null;
      const created = await jira.create(fields).catch(async (error: unknown) => {
        const status = (error as { status?: number })?.status;
        if (status && [400, 401, 403, 404, 422].includes(status)) {
          await d.kv.set(ledgerKey, { key: issue.idempotencyKey, state: 'failed', at: ctx.now(), attempts: (latest?.attempts ?? 0) + 1 } satisfies LedgerEntry);
        }
        throw error;
      });
      await d.kv.set(ledgerKey, { key: issue.idempotencyKey, state: 'created', remoteKey: created.key, at: ctx.now(), attempts: (entry?.attempts ?? 0) + 1 } satisfies LedgerEntry);
      results.push({ role: issue.role, summary: issue.summary, outcome: 'created', key: created.key, detail: accountId ? 'assigned' : issue.assignee ? `${issue.assignee.name} not mapped to a Jira account; left unassigned` : 'unassigned' });
      keyByIssue.set(issue.idempotencyKey, created.key);
    } catch (e) {
      // Leave the entry pending: the next attempt searches for the token before writing again.
      results.push({ role: issue.role, summary: issue.summary, outcome: 'failed', detail: (e as Error).message });
    } finally {
      await releaseLock(d.kv, lock);
    }
  }
  const links: CommitResult['links'][number][] = [];
  const recall = keyByIssue.get(proposal.issues.find(i => i.role === 'recall')?.idempotencyKey ?? '');
  if (recall) {
    const types = await jira.linkTypes();
    const rel = types.find((t) => /^relates( to)?$/i.test(t.name));
    for (const issue of proposal.issues) {
      const from = keyByIssue.get(issue.idempotencyKey);
      if (!from) continue;
      const targets = issue.role === 'recall' ? issue.linkTo : [recall, ...issue.linkTo];
      for (const to of targets) {
        if (to === from) continue;
        if (!rel) {
          links.push({ from, to, outcome: 'failed', detail: 'No neutral Relates link type was available.' });
          continue;
        }
        const lk = `link:${from}:${to}`;
        if (left() < LINK_RESERVE_MS) {
          if (!await d.kv.get(lk)) links.push({ from, to, outcome: 'retry', detail: 'not attempted: this request ran out of time. Commit again to create this link.' });
          continue;
        }
        const lock = await acquireLock(d.kv, lk + ':lock', ctx);
        if (!lock) {
          links.push({ from, to, outcome: 'retry', detail: 'Another commit is creating this link. Commit again in a moment to confirm it.' });
          continue;
        }
        try {
          if (await d.kv.get(lk)) continue;
          await jira.link(rel.name, from, to);
          await d.kv.set(lk, { at: ctx.now() });
          links.push({ from, to, outcome: 'linked', detail: rel.name });
        } catch (e) {
          links.push({ from, to, outcome: 'failed', detail: (e as Error).message });
        } finally {
          await releaseLock(d.kv, lock);
        }
      }
    }
  }
  // A different user may have opened another campaign while Jira was processing the request.
  await d.kv.set(`incident:${campaignId}:${proposal.incidentRevision}`, { at: ctx.now(), results, links, projectKey: input.projectKey });
  for (const issue of proposal.issues) {
    const remoteKey = keyByIssue.get(issue.idempotencyKey);
    if (remoteKey) await d.kv.set(`issue:${remoteKey}`, {
      campaignId, incidentRevision: proposal.incidentRevision, role: issue.role, summary: issue.summary,
      ...((issue.role === 'review' || issue.role === 'export') ? { deliveryId: issue.subject.slice('delivery:'.length) } : {}),
    });
  }
  await audit(d, ctx, campaignId, 'jira.commit', `${results.filter((r) => r.outcome === 'created').length} created, ${results.filter((r) => r.outcome !== 'created').length} other`, campaignDigest, campaignDigest);
  return { results, links };
}

function adf(text: string) {
  return { type: 'doc', version: 1, content: text.split('\n\n').map((p) => ({ type: 'paragraph', content: p ? [{ type: 'text', text: p }] : [] })) };
}

export interface GraphRun {
  readonly at: string;
  readonly query: string;
  readonly campaignIssue: string;
  readonly ari: string;
  readonly accountId: string;
  readonly returnedKeys: readonly string[];
  readonly delta: GraphDelta;
  readonly errors: readonly unknown[];
  readonly truncated: boolean;
  readonly source: 'teamwork-graph';
  readonly revision: number;
  readonly pages: number;
  readonly comparison: Handoff;
  readonly reference: string;
  readonly decisionDigest: string;
}

interface CheckTarget { campaignId: string; revision: number; digest: string }
interface Reference extends CheckTarget {
  reference: string; root: string; cloudId: string; at: string; decisionDigest: string;
  /** What that check showed, so the next one can say what is different. Absent on references from older builds. */
  seen?: CheckView;
}

/** The part of a check a person would compare: Jira status, delivery decision and totals. No summaries, no media. */
interface CheckView {
  readonly partial: boolean;
  readonly items: readonly { readonly key: string; readonly status: string | null; readonly category: string | null;
    readonly delivery: string | null; readonly decision: string | null; readonly frames: number | null }[];
  readonly totals: Readonly<Record<string, number | string | null>>;
}
/**
 * Differences between two checks that the reads actually support. An incomplete read says nothing about what it left
 * out, so anything that depends on absence or on the whole set is null unless both sides needed for it were complete.
 */
export interface CheckChanges {
  readonly previousPartial: boolean;
  readonly currentPartial: boolean;
  /** Both checks read a status for the item, and it differs. */
  readonly statuses: readonly { readonly key: string; readonly from: string; readonly to: string }[];
  /** At least one check could not read the item's status, so it cannot be compared. */
  readonly statusUnknown: readonly string[];
  readonly decisions: readonly { readonly key: string; readonly from: string; readonly to: string; readonly framesFrom: number; readonly framesTo: number }[];
  readonly remapped: readonly string[];
  /** Visible now and not in the previous check. Only new if that check was complete. */
  readonly appeared: readonly string[];
  /** Null when the current read is partial: a missing key then proves nothing, and naming it could reveal a hidden item. */
  readonly noLongerLinked: readonly string[] | null;
  /** Null unless both checks were complete: a total moves when coverage moves. */
  readonly totals: readonly { readonly name: string; readonly from: number | string | null; readonly to: number | string | null }[] | null;
}

function viewOf(run: Pick<GraphRun, 'delta' | 'truncated' | 'comparison'>): CheckView {
  const mapped = new Map(run.comparison.mapped.map((m) => [m.key, m]));
  return {
    partial: run.truncated,
    items: [...run.delta.linked].sort((a, b) => a.key.localeCompare(b.key)).map((i) => {
      const m = mapped.get(i.key);
      return { key: i.key, status: i.status ?? null, category: i.statusCategory ?? null,
        delivery: m?.id ?? null, decision: m?.decision ?? null, frames: m?.affectedFrames ?? null };
    }),
    totals: { ...run.comparison.after },
  };
}

function changesSince(before: CheckView, now: CheckView, removed: readonly string[]): CheckChanges {
  const old = new Map(before.items.map((i) => [i.key, i]));
  const both = now.items.flatMap((i) => { const was = old.get(i.key); return was ? [{ was, is: i }] : []; });
  const unread = ({ was, is }: (typeof both)[number]) => !was.status || !is.status || !was.category || !is.category;
  return {
    previousPartial: before.partial, currentPartial: now.partial,
    statuses: both.filter((x) => !unread(x) && (x.was.status !== x.is.status || x.was.category !== x.is.category)).map(({ was, is }) => ({ key: is.key, from: was.status!, to: is.status! })),
    statusUnknown: both.filter(unread).map(({ is }) => is.key),
    decisions: both.flatMap(({ was, is }) => (was.delivery === is.delivery && was.decision !== null && is.decision !== null && (was.decision !== is.decision || was.frames !== is.frames)
      ? [{ key: is.key, from: was.decision, to: is.decision, framesFrom: was.frames ?? 0, framesTo: is.frames ?? 0 }] : [])),
    remapped: both.filter(({ was, is }) => was.delivery !== is.delivery).map(({ is }) => is.key),
    appeared: now.items.filter((i) => !old.has(i.key)).map((i) => i.key),
    noLongerLinked: now.partial ? null : removed.filter((k) => old.has(k)),
    totals: before.partial || now.partial ? null
      : Object.keys(now.totals).filter((k) => now.totals[k] !== before.totals[k]).map((name) => ({ name, from: before.totals[name] ?? null, to: now.totals[name] ?? null })),
  };
}
const viewerKey = (accountId: string) => digestOf(accountId);
const lastCheckKey = (accountId: string) => `handoff:${viewerKey(accountId)}`;
const lastRunKey = (id: string, actor: string) => `graphrun:${id}:${viewerKey(actor)}`;
const KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

/** A fresh read for the workbench or agent. Never consume another viewer's graph snapshot. */
async function inspectGraph(d: Deps, ctx: Ctx, root: string, target?: CheckTarget) {
  if (!d.graph || !d.jira || !ctx.accountId || !ctx.cloudId) throw new UserError('Connect Jira and Teamwork Graph as a signed-in user.');
  if (!KEY.test(root)) throw new UserError('Enter the Jira key of the campaign.');
  if (target && !/^[A-Za-z0-9_.-]{1,64}$/.test(target.campaignId)) throw new UserError('Invalid campaign ID.');
  const s = target ? await authorized(d, ctx, target.campaignId) : await currentCampaign(d);
  if (!s) throw new UserError('No campaign saved yet.');
  if (target && (s.revision !== target.revision || s.digest !== target.digest)) throw new ConflictError('The saved revision changed. Refresh the campaign before comparing linked work.');
  if (s.campaign.campaignIssueKey && s.campaign.campaignIssueKey !== root) throw new UserError('Use the campaign work item saved with this project.');
  const issue = await d.jira.issue(root);
  if (!issue || issue.key !== root) throw new UserError('This campaign item is no longer visible under that key. Check Jira and try again.');
  if (!/^\d+$/.test(issue.id)) throw new UserError('No numeric campaign issue ID returned by Jira.');
  const ari = `ari:cloud:jira:${ctx.cloudId}:issue/${issue.id}`;
  const baselineKey = `graph:${s.campaign.id}:${root}:${viewerKey(ctx.accountId)}`;
  const [res, prev, mappings] = await Promise.all([
    d.graph.hierarchy(ari, ['LINKED', 'CHILD']),
    d.kv.get<string[]>(baselineKey),
    d.kv.get<WorkLink[]>(`mappings:${s.campaign.id}`),
  ]);
  // A saved delivery stays in scope even after a viewer loses visibility or a link disappears.
  const tracked = s.campaign.deliveries.flatMap(x => x.jira?.source === 'teamwork-graph' ? [x.jira.key] : []);
  const previous = [...new Set([...(prev ?? []), ...tracked])];
  const full = reconcileGraph(s.campaign, previous, res.items, mappings ?? []);
  // Missing keys come from history. A past read is insufficient authority to show them now.
  let partial = res.truncated || res.errors.length > 0;
  if (!partial) for (const { key } of full.removed) {
    if (!await visibleIssue(d.jira, key)) { partial = true; break; }
  }
  const delta = partial ? { ...full, removed: [] } : full;
  const seen = new Set<string>();
  for (const j of delta.joined) {
    const known = [...s.campaign.deliveries, ...(s.campaign.pendingDeliveries ?? [])].find(x => x.id === j.deliveryId);
    if (!known || seen.has(j.deliveryId) || (known.jira?.key && known.jira.key !== j.item.key)) {
      throw new UserError('Conflicting work item mappings. Review the delivery mapping before continuing.');
    }
    seen.add(j.deliveryId);
  }
  const projection = projectLinks(s.campaign, delta, root);
  const comparison = compareHandoff(s.campaign, projection, delta.joined);
  const returnedKeys = res.items.map(i => i.key).sort();
  const decisionDigest = digestOf({ root, ari, revision: s.revision, partial,
    items: [...res.items].sort((a,b) => a.key.localeCompare(b.key)).map(i => [i.key, i.ari, i.status, i.statusCategory]),
    projection: comparison.projectedDigest, removed: delta.removed.map(x => x.key).sort(),
    before: comparison.before, after: comparison.after, repairs: comparison.repairs });
  const at = ctx.now();
  const reference = digestOf([ctx.accountId, decisionDigest, at]).slice(0, 12).toUpperCase();
  const run: GraphRun = {
    at, reference, decisionDigest, query: 'jiraWorkItemHierarchy, linked and child items confirmed in Jira', campaignIssue: root,
    ari, accountId: ctx.accountId, returnedKeys, delta, errors: res.errors, truncated: partial,
    pages: res.pages ?? 1, revision: s.revision, source: 'teamwork-graph', comparison,
  };
  const head = await d.kv.get<Head>(`campaign:${s.campaign.id}:head`);
  if (head?.revision !== s.revision || head.digest !== s.digest) throw new ConflictError('The project changed during the graph read. Refresh and try again.');
  const ref: Reference = { reference, root, decisionDigest, at, cloudId: ctx.cloudId, campaignId: s.campaign.id, revision: s.revision, digest: s.digest, seen: viewOf(run) };
  // Keep unresolved mapped links in view across retries until the relationship returns.
  const retained = partial ? previous : delta.removed.filter(x => x.deliveryId).map(x => x.key);
  const baseline = [...new Set([...retained, ...returnedKeys])];
  return { run, ref, baselineKey, baseline, projection };
}

export async function refreshGraph(d: Deps, ctx: Ctx, root: string, target?: CheckTarget): Promise<GraphRun> {
  const { run, ref, baselineKey, baseline } = await inspectGraph(d, ctx, root, target);
  await d.kv.set(baselineKey, baseline);
  // Keep proof small. No unbounded media payloads, Jira text or raw GraphQL response in KVS.
  const { at, query, delta, source, revision, truncated } = run;
  await d.kv.set(lastRunKey(ref.campaignId, ctx.accountId), { at, query, delta, source, revision, truncated, digest: ref.digest });
  await d.kv.set(lastCheckKey(ctx.accountId), ref);
  return run;
}

/** GET action. The short reference locates a viewer's latest check, never authorizes access. */
export async function recheckGraph(d: Deps, ctx: Ctx, input: string) {
  const reference = input.trim().toUpperCase();
  if (!ctx.accountId || !/^[0-9A-F]{12}$/.test(reference)) throw new UserError('Open the handoff in CutRecall and use its current reference.');
  const ref = await d.kv.get<Reference>(lastCheckKey(ctx.accountId));
  if (!ref || ref.reference !== reference || (ctx.cloudId && ctx.cloudId !== ref.cloudId)) {
    throw new UserError('That check is unavailable for this user or was replaced. Read linked work again in CutRecall.');
  }
  const age = Date.parse(ctx.now()) - Date.parse(ref.at);
  if (!Number.isFinite(age) || age < 0 || age > 15 * 60_000) throw new UserError('Check expired. Read linked work again in CutRecall.');
  // The site ID is taken from the signed-in workbench context, never from an agent argument.
  const { run, projection } = await inspectGraph(d, { ...ctx, cloudId: ref.cloudId }, ref.root, ref);
  const latest = await d.kv.get<Reference>(lastCheckKey(ctx.accountId));
  const elapsed = Date.parse(run.at) - Date.parse(ref.at);
  if (latest?.reference !== reference || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 15 * 60_000) {
    throw new ConflictError('Check expired or replaced. Read linked work again.');
  }
  return {
    run, projection, changed: run.decisionDigest !== ref.decisionDigest, checkedAt: ref.at,
    changes: ref.seen ? changesSince(ref.seen, viewOf(run), run.delta.removed.map((x) => x.key)) : null,
  };
}

export interface GraphReview {
  readonly reference: string;
  readonly decisionDigest: string;
}

// Compare associations independently of the client action label or declared link source.
function bindings(c?: Campaign) {
  return digestOf({
    root: c?.campaignIssueKey ?? null,
    linked: (c?.deliveries ?? []).filter(x => x.jira).map(x => [x.id, x.jira]).sort(),
    pending: (c?.pendingDeliveries ?? []).filter(x => x.jira).map(x => [x.id, x.jira]).sort(),
  });
}

/** Every Jira key a campaign links a delivery to. Each is bound to the campaign so the validator can find it. */
const linkedKeys = (c: Campaign) => [...new Set([...c.deliveries, ...(c.pendingDeliveries ?? [])].flatMap(x => x.jira?.key ? [x.jira.key] : []))];

/** Refuse before anything is written: a work item gates exactly one campaign. */
async function requireOwnLinks(d: Deps, c: Campaign) {
  for (const key of linkedKeys(c)) {
    const owner = await d.kv.get<string>('mapped-campaign:' + key);
    if (owner !== undefined && owner !== c.id) throw new UserError(`Work item ${key} already belongs to another campaign. Choose a different work item.`);
  }
}

/** After a committed save. Returns keys another campaign claimed in the meantime; the save itself stands. */
async function bindLinks(d: Deps, c: Campaign): Promise<string[]> {
  const lost: string[] = [];
  for (const key of linkedKeys(c)) {
    const binding = 'mapped-campaign:' + key;
    if (!(await d.kv.setIfAbsent(binding, c.id)) && await d.kv.get<string>(binding) !== c.id) lost.push(key);
  }
  return lost;
}

const SUBJECT_KEYS = ['editKey', 'pictureDigest', 'artifactSha256', 'publishAt', 'findingsDigest'] as const;

/**
 * Bind approvals at the server. One recorded in the prior revision may be kept or removed, never edited.
 * A new one is recorded for the signed-in account, must name the exact subject the server computes for
 * its delivery in this campaign on real time, and the delivery must be approvable (the ops.approve rule).
 * Returns the approvals to store; the bundled approvals of a sample campaign are kept on its first save.
 */
function bindApprovals(ctx: Ctx, prior: Campaign | undefined, proposed: Campaign): Approval[] {
  if (!prior && proposed.synthetic) return [...proposed.approvals];
  const recorded = new Map((prior?.approvals ?? []).map(a => [a.id, a]));
  const simulated = proposed.asOf ? ' Approvals are checked on real time: return to planning, review and approve again.' : '';
  let analysis: CampaignAnalysis | undefined;
  return proposed.approvals.map((a, i) => {
    const field = `approvals[${i}]`;
    const old = recorded.get(a.id);
    if (old) {
      if (digestOf(a) === digestOf(old)) return old;
      // A client that has not adopted the stored record resubmits it without the stamped account.
      const restored = { ...a, reviewer: { ...a.reviewer, accountId: old.reviewer.accountId } };
      if (a.reviewer.accountId === undefined && old.reviewer.accountId !== undefined && digestOf(restored) === digestOf(old)) return old;
      throw new UserError(`${field} (${a.id}) differs from the recorded approval. An approval can be kept or removed, not edited.`);
    }
    if (!ctx.accountId) throw new UserError('Approvals must be recorded by a signed-in user.');
    if (a.reviewer.accountId !== undefined && a.reviewer.accountId !== ctx.accountId) {
      throw new UserError(`${field}.reviewer.accountId must be your own account. CutRecall records approvals for the signed-in user only.`);
    }
    analysis ??= analyzeCampaign(withoutSimulation(proposed));
    const d = analysis.deliveries.find(x => x.delivery.id === a.deliveryId);
    if (!d) throw new UserError(`${field}.deliveryId names no delivery in this campaign.`);
    const name = d.delivery.label;
    if (a.decision === 'approved') {
      if (d.status === 'hold' || d.status === 'takedown-required' || d.status === 'review-required') throw new UserError(`${field}: Cannot approve ${name}: ${d.label} (${d.headline}).${simulated}`);
      if (!d.verification.ok) throw new UserError(`${field}: Cannot approve ${name}: ${d.verification.label}. ${d.verification.message}`);
    }
    const edit = analysis.index.edit(d.editKey);
    const expected: Record<(typeof SUBJECT_KEYS)[number], string | undefined> = {
      editKey: d.editKey, pictureDigest: edit ? pictureDigest(edit) : undefined, artifactSha256: d.delivery.render?.artifactSha256,
      publishAt: d.delivery.publishAt, findingsDigest: d.findingsDigest,
    };
    for (const k of SUBJECT_KEYS) {
      if (!a.subject[k]) throw new UserError(`${field}.subject.${k} is missing. An approval must name the timeline, picture, render, schedule and findings the reviewer saw.`);
      if (a.subject[k] !== expected[k]) throw new UserError(`${field}.subject.${k} does not match what CutRecall computes for ${name}. Review the current render and approve again.${simulated}`);
    }
    return { ...a, reviewer: { ...a.reviewer, accountId: ctx.accountId } };
  });
}

/** The only workbench save path. A graph preview is a separate, server-rebuilt revision. */
export async function saveReviewedCampaign(d: Deps, ctx: Ctx, input: unknown, expected: number | null, action: string, review?: GraphReview) {
  const submitted = validateCampaign(input);
  const prior = await authorized(d, ctx, submitted.id);
  // Sample data opens to every account and keeps bundled approvals; a project cannot switch in or out of it.
  if (prior && prior.campaign.synthetic !== submitted.synthetic) throw new UserError('campaign.synthetic cannot change after the first save. Start a new campaign instead.');
  // Server-stamped approvals change the stored digest. Store them, and return them so the client holds
  // exactly the saved revision. The graph branch below compares digests after this normalisation.
  const approvals = bindApprovals(ctx, prior?.campaign, submitted);
  const stamped = digestOf(approvals) !== digestOf(submitted.approvals);
  const proposed: Campaign = stamped ? { ...submitted, approvals } : submitted;
  const promoted = prior?.campaign.pendingDeliveries?.some(p => proposed.deliveries.some(x => x.id === p.id));
  const retry = 'Read linked work again, preview the result and review the changes before saving.';
  if (!review) {
    if (promoted || bindings(prior?.campaign) !== bindings(proposed)) throw new ConflictError(retry);
    await requireSources(d.jira, proposed);
    await requireOwnLinks(d, proposed);
    const saved = await saveCampaign(d, ctx, proposed, expected, action);
    const unbound = await bindLinks(d, proposed);
    return { ...saved, ...(stamped ? { approvals } : {}), ...(unbound.length ? { unbound } : {}) };
  }
  if (!prior || prior.revision !== expected || typeof review.reference !== 'string') throw new ConflictError(retry);
  const { run, changed, projection } = await recheckGraph(d, ctx, review.reference).catch(() => {
    throw new ConflictError('Could not verify the current Jira links. ' + retry);
  });
  if (changed || run.truncated || review.decisionDigest !== run.decisionDigest ||
      run.revision !== expected || projection.id !== proposed.id || run.comparison.baselineDigest !== prior.digest ||
      run.comparison.projectedDigest !== digestCampaign(proposed) || digestCampaign(projection) === prior.digest) {
    throw new ConflictError('Linked work changed or the preview is incomplete. ' + retry);
  }
  await requireSources(d.jira, projection);
  await requireOwnLinks(d, projection);
  const saved = await saveCampaign(d, ctx, projection, expected, `graph.confirmed · read ${run.at}`);
  const unbound = await bindLinks(d, projection);
  return { ...saved, graphReadAt: run.at, ...(stamped ? { approvals: [...projection.approvals] } : {}), ...(unbound.length ? { unbound } : {}) };
}

export async function reviewMapping(d: Deps, ctx: Ctx, p: SavedTarget & { issueKey: string; deliveryId: string }) {
  const s = await requireCampaign(d, ctx, p);
  if (!await visibleIssue(d.jira, p.issueKey)) throw new UserError('Enter a visible delivery work item key.');
  const rows = [...s.campaign.deliveries, ...(s.campaign.pendingDeliveries ?? [])];
  if (!rows.some(x => x.id === p.deliveryId)) throw new UserError('Choose a saved delivery.');
  const list = await d.kv.get<WorkLink[]>(`mappings:${p.campaignId}`) ?? [];
  return { previous: list.find(x => x.issueKey === p.issueKey)?.deliveryId ?? null, next: p.deliveryId };
}

/** `ctx` supplies the clock and actor for the lock; without it the lock uses the wall clock. */
export async function setMapping(d: Deps, campaignId: string, link: WorkLink, previous?: string | null, ctx?: Pick<Ctx, 'now' | 'accountId' | 'correlationId'>): Promise<WorkLink[]> {
  if (!validId(campaignId)) throw new UserError('Invalid project ID.');
  // A lock left by a save that was killed expires, so mappings cannot be blocked for good.
  const lock = await acquireLock(d.kv, `mappings:${campaignId}:lock`, ctx ?? { now: () => new Date().toISOString() });
  if (!lock) throw new ConflictError('Another mapping is being saved. Review it again.');
  try { return await writeMapping(d, campaignId, link, previous); }
  finally { await releaseLock(d.kv, lock); }
}

async function writeMapping(d: Deps, campaignId: string, link: WorkLink, previous?: string | null) {
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(link.issueKey)) throw new UserError('Issue key must look like PROJ-123');
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(campaignId)) throw new UserError('Invalid project ID.');
  const saved = await loadCampaign(d, campaignId);
  if (!saved || ![...saved.campaign.deliveries, ...(saved.campaign.pendingDeliveries ?? [])].some(x => x.id === link.deliveryId)) {
    throw new UserError('Map a delivery from the saved campaign.');
  }
  const existing = await d.kv.get<WorkLink[]>(`mappings:${campaignId}`) ?? [];
  const old = existing.find(m => m.issueKey === link.issueKey)?.deliveryId ?? null;
  if (previous !== undefined ? old !== previous : old && old !== link.deliveryId) {
    throw new ConflictError('Review the existing mapping before correcting it.');
  }
  if (saved.campaign.deliveries.some(x => x.jira &&
    ((x.jira.key === link.issueKey && x.id !== link.deliveryId) || (x.id === link.deliveryId && x.jira.key !== link.issueKey)))) {
    throw new UserError('This delivery has a saved Jira link. Reconcile that link before remapping.');
  }
  const list = existing.filter(m => m.issueKey !== link.issueKey);
  if (list.some(m => m.deliveryId === link.deliveryId)) throw new UserError('That delivery already has a mapping. Use one work item per delivery.');
  // The workflow validator runs without the user's open browser tab. Bind it to this project.
  const binding = 'mapped-campaign:' + link.issueKey;
  if (!(await d.kv.setIfAbsent(binding, campaignId)) && await d.kv.get<string>(binding) !== campaignId) {
    throw new UserError('This work item already belongs to another campaign. Choose a different work item.');
  }
  list.push(link);
  await d.kv.set(`mappings:${campaignId}`, list);
  return list;
}

/**
 * Retire a mapping that is wrong or no longer needed. The caller names the delivery it believes the work
 * item is mapped to (`previous`), so a stale screen cannot retire a mapping someone just corrected. The
 * work item is released for another campaign unless the saved campaign itself still links it.
 */
export async function retireMapping(d: Deps, ctx: Ctx, p: SavedTarget & { issueKey: string; previous: string | null }): Promise<WorkLink[]> {
  if (!KEY.test(p.issueKey)) throw new UserError('Issue key must look like PROJ-123');
  const s = await requireCampaign(d, ctx, p);
  const id = s.campaign.id;
  const lock = await acquireLock(d.kv, `mappings:${id}:lock`, ctx);
  if (!lock) throw new ConflictError('Another mapping is being saved. Review it again.');
  try {
    const existing = await d.kv.get<WorkLink[]>(`mappings:${id}`) ?? [];
    const current = existing.find((m) => m.issueKey === p.issueKey);
    const linked = linkedKeys(s.campaign).includes(p.issueKey);
    if (!current && !linked) throw new UserError(`${p.issueKey} is not mapped in this campaign.`);
    if ((current?.deliveryId ?? null) !== p.previous) throw new ConflictError('The mapping changed since you reviewed it. Review it again before retiring it.');
    if (linked) throw new UserError(`The saved campaign links ${p.issueKey} to a delivery. Remove that link and save before retiring the mapping.`);
    const list = existing.filter((m) => m.issueKey !== p.issueKey);
    await d.kv.set(`mappings:${id}`, list);
    // Release the work item only if this campaign holds it; another campaign's claim is not ours to remove.
    const binding = 'mapped-campaign:' + p.issueKey;
    if (await d.kv.get<string>(binding) === id) await d.kv.delete(binding);
    await audit(d, ctx, id, 'mapping.retired', `${p.issueKey} from ${current?.deliveryId ?? 'unknown'}`, s.digest, s.digest);
    return list;
  } finally {
    await releaseLock(d.kv, lock);
  }
}

export async function visibleAudit(d: Deps, ctx: Ctx, target: SavedTarget) {
  const s = await requireCampaign(d, ctx, target);
  const trail = await auditTrail(d, s.campaign.id);
  const keys = new Set(trail.flatMap(e => (e.action + ' ' + e.subject).match(/\b[A-Z][A-Z0-9_]+-\d+\b/g) ?? []));
  // Never edit a hash-chained event to redact it. Withhold the whole chain instead.
  for (const key of keys) if (!await visibleIssue(d.jira, key)) return [];
  return trail;
}

export async function evidence(d: Deps, ctx: Ctx, target: SavedTarget, requested: PlanOptions = {}, simulation?: unknown) {
  const s = await requireCampaign(d, ctx, target);
  const options = planOptionsOf(requested);
  if (simulation !== undefined) {
    const c = validateCampaign(simulation);
    if (c.id !== s.campaign.id) throw new UserError('Campaign mismatch.');
    await requireSources(d.jira, c);
    const analysis = analyzeCampaign(c);
    return buildEvidence(c, analysis, planRepairs(c, options, analysis), {
      generatedAt: ctx.now(), simulation: true, savedRevision: s.revision,
      integrations: { jira: 'unverified', teamworkGraph: 'unverified', rovo: 'unverified' },
    });
  }
  const a = analyzeCampaign(s.campaign);
  const plan = planRepairs(s.campaign, options, a);
  const last = await d.kv.get<Pick<GraphRun, 'at' | 'query' | 'source' | 'delta' | 'revision' | 'truncated'> & { digest: string }>(lastRunKey(s.campaign.id, ctx.accountId));
  const run = last && last.revision === s.revision && last.digest === s.digest && !last.truncated ? last : null;
  let include = !!run;
  if (run) for (const row of [...run.delta.linked, ...run.delta.removed]) {
    if (!await visibleIssue(d.jira, row.key)) { include = false; break; }
  }
  const audit = await visibleAudit(d, ctx, target);
  return buildEvidence(s.campaign, a, plan, {
    generatedAt: ctx.now(), savedRevision: s.revision, ...(audit.length ? { audit } : {}),
    integrations: { storage: 'verified', jira: 'unverified', rovo: 'unverified',
      teamworkGraph: include && run?.delta.joined.length ? 'verified' : 'unverified' },
    ...(run && include ? { graph: { at: run.at, query: run.query, delta: run.delta, source: run.source } } : {}),
  });
}

/**
 * What every Jira-side decision is computed from: real time, and only approvals recorded for a signed-in
 * account. The bundled approvals of a sample name fictional reviewers; they keep the workbench demo
 * readable but must not clear a real work item.
 */
function authoritative(c: Campaign): Campaign {
  const live = withoutSimulation(c);
  return { ...live, approvals: live.approvals.filter((a) => !!a.reviewer.accountId) };
}

/** Approvals on record that the Jira side does not count, by delivery, for the refusal text. */
function unrecordedApprovals(c: Campaign, deliveryId: string): string[] {
  return [...new Set(c.approvals.filter((a) => a.deliveryId === deliveryId && a.decision === 'approved' && !a.reviewer.accountId).map((a) => a.reviewer.name))];
}

async function campaignForIssue(d: Deps, issueKey: string) {
  const id = await d.kv.get<string>('mapped-campaign:' + issueKey);
  if (id) {
    const saved = await loadCampaign(d, id);
    if (!saved) throw new UserError('The project for this mapped work item cannot be loaded.');
    return saved;
  }
  // Older installations saved links without a reverse binding. Use the last saved campaign only when it
  // names this work item itself; an unrelated work item is not judged by whichever project was saved last.
  const current = await currentCampaign(d);
  if (!current) return null;
  if (linkedKeys(current.campaign).includes(issueKey)) return current;
  const mappings = (await d.kv.get<WorkLink[]>(`mappings:${current.campaign.id}`)) ?? [];
  return mappings.some(m => m.issueKey === issueKey) ? current : null;
}

/** What the issue panel shows for one work item. */
export async function issueContext(d: Deps, issueKey: string, ctx?: Ctx) {
  const generated = await d.kv.get<{ campaignId: string; deliveryId?: string; role: string; summary: string }>(`issue:${issueKey}`);
  const s = generated ? await loadCampaign(d, generated.campaignId) : await campaignForIssue(d, issueKey);
  if (!s) return { campaign: null };
  const mappings = (await d.kv.get<WorkLink[]>(`mappings:${s.campaign.id}`)) ?? [];
  const deliveryIds = new Set([...s.campaign.deliveries.filter((x) => x.jira?.key === issueKey).map((x) => x.id), ...mappings.filter((m) => m.issueKey === issueKey && m.deliveryId).map((m) => m.deliveryId!)]);
  if (!generated && !deliveryIds.size) return { campaign: null };
  if (ctx) {
    if (!await visibleIssue(d.jira, issueKey)) throw new UserError('Work item unavailable.');
    await requireCampaign(d, ctx, { campaignId: s.campaign.id, expectedRevision: s.revision, digest: s.digest });
  }
  // The panel sits in Jira next to the validator and the clearance field, so it shows the same real-time view.
  const live = authoritative(s.campaign);
  const a = analyzeCampaign(live);
  const rows = a.deliveries.filter((x) => generated ? !generated.deliveryId || generated.deliveryId === x.delivery.id : deliveryIds.has(x.delivery.id));
  const review = new Map<string, PolicyDependent>((await policyReviewFor(d, { campaign: live }, { now: (ctx?.now ?? (() => new Date().toISOString()))(), analysis: a })).dependents.map((x) => [x.deliveryId, x]));
  return {
    campaign: { id: s.campaign.id, label: s.campaign.label, revision: s.revision, synthetic: s.campaign.synthetic },
    generated,
    deliveries: rows.map((x) => ({ id: x.delivery.id, label: x.delivery.label, status: x.status, statusLabel: x.label, clearance: clearanceOf(x), policyReview: review.get(x.delivery.id)?.reason ?? null, simulatedClock: s.campaign.asOf ?? null, headline: x.headline, output: x.affectedSpans.map(inclusiveLabel), nextAction: x.nextAction, owner: x.nextOwner?.name ?? null, path: x.violations[0] ? pathSummary(x.violations[0].path) : null })),
  };
}

/** The gate decision for a linked work item: real time, recorded approvals only, and current policy sources. */
async function decide(d: Deps, ctx: Ctx, campaign: Campaign, issueKey: string, mappings: readonly WorkLink[]): Promise<GateDecision> {
  const live = authoritative(campaign);
  const analysis = analyzeCampaign(live);
  let g = releaseGate(live, issueKey, { now: ctx.now(), mappings, analysis });
  // Say why an approval that is on record did not count, instead of a bare "needs approval".
  const notes = g.lines.filter((l) => l.blocks && l.clearance === 'Awaiting approval').flatMap((l) => {
    const names = unrecordedApprovals(campaign, l.deliveryId);
    return names.length ? [`The approval on record for ${l.label} (${names.join(', ')}) has no Jira account, so it does not count here. Approve the verified render in CutRecall as a signed-in reviewer.`] : [];
  });
  if (notes.length) {
    const text = `${g.message} ${notes.join(' ')}`;
    g = { ...g, message: text.length > 1500 ? text.slice(0, 1497) + '…' : text };
  }
  // A rule bound to a Confluence page that changed, became unreadable or was not checked recently needs review first.
  const review = await policyReviewFor(d, { campaign: live }, { now: ctx.now(), analysis });
  return withPolicyReview(g, review.dependents);
}

/**
 * Release Gate check for one work item, run by the Jira workflow validator. Unlinked work items pass.
 * A refusal is written to the audit trail so the record shows who tried to publish what.
 */
export async function gateCheck(d: Deps, ctx: Ctx, issueKey: string): Promise<GateDecision & { campaignId?: string; revision?: number }> {
  const s = await campaignForIssue(d, issueKey);
  if (!s) return { allow: true, message: `${issueKey} is not linked to a CutRecall delivery.`, lines: [], checkedAt: ctx.now() };
  const mappings = (await d.kv.get<WorkLink[]>(`mappings:${s.campaign.id}`)) ?? [];
  if (!mappings.some(m => m.issueKey === issueKey) && !s.campaign.deliveries.some(x => x.jira?.key === issueKey) &&
      await d.kv.get('mapped-campaign:' + issueKey)) {
    await audit(d, ctx, s.campaign.id, 'gate.refused', `${issueKey}: incomplete mapping`, s.digest, s.digest);
    return { allow: false, checkedAt: ctx.now(), lines: [], message: 'CutRecall mapping incomplete. Review the mapping in the saved campaign before publishing.' };
  }
  const pending = mappings.find(m => m.issueKey === issueKey && !s.campaign.deliveries.some(x => x.id === m.deliveryId));
  const g: GateDecision = pending ? {
    allow: false, checkedAt: ctx.now(),
    message: 'CutRecall cannot verify this mapped delivery yet. Read linked work, review the preview and save the campaign before publishing.',
    lines: [{ deliveryId: pending.deliveryId ?? 'unknown', label: 'Pending delivery', clearance: 'Review required', blocks: true, reason: 'Pending mapping' }],
  } : await decide(d, ctx, s.campaign, issueKey, mappings);
  if (!g.allow) await audit(d, ctx, s.campaign.id, 'gate.refused', `${issueKey}: ${g.lines.filter((l) => l.blocks).map((l) => `${l.deliveryId} ${l.clearance}`).join(', ')}`, s.digest, s.digest);
  return { ...g, campaignId: s.campaign.id, revision: s.revision };
}

export interface ClearanceSync {
  readonly at: string;
  readonly revision: number;
  readonly fieldId?: string;
  readonly updated: readonly { readonly key: string; readonly value: string }[];
  readonly skipped: readonly { readonly key: string; readonly why: string }[];
}

/** Write the "Release clearance" field on every work item linked to a delivery, from the saved revision. */
export async function syncClearance(d: Deps, ctx: Ctx, target?: CheckTarget): Promise<ClearanceSync> {
  if (!d.jira) throw new UserError('Jira is not connected in this environment.');
  const s = target ? await authorized(d, ctx, target.campaignId) : await currentCampaign(d);
  if (!s) throw new UserError('No campaign saved yet.');
  if (target && (target.revision !== s.revision || target.digest !== s.digest)) throw new ConflictError('Reload before syncing a newer campaign revision.');
  const mappings = (await d.kv.get<WorkLink[]>(`mappings:${s.campaign.id}`)) ?? [];
  // Never write Published or Clear from a simulated clock: the field reflects real-time clearance.
  const live = authoritative(s.campaign);
  const values = clearanceByIssue(live, analyzeCampaign(live), mappings);
  const updates: { issueId: string; value: string; key: string }[] = [];
  const skipped: { key: string; why: string }[] = [];
  for (const [key, value] of values) {
    const ref = await d.jira.issue(key);
    if (ref) updates.push({ issueId: ref.id, value, key });
    else skipped.push({ key, why: 'not visible to you' });
  }
  let fieldId: string | undefined;
  if (updates.length) fieldId = (await d.jira.setReleaseClearance(updates.map(({ issueId, value }) => ({ issueId, value })), ctx.cloudId || undefined)).fieldId;
  const result: ClearanceSync = { at: ctx.now(), revision: s.revision, ...(fieldId ? { fieldId } : {}), updated: updates.map(({ key, value }) => ({ key, value })), skipped };
  await d.kv.set(`clearance:${s.campaign.id}:latest`, result);
  return result;
}
export interface StoredDraft {
  readonly draft: RestrictionDraft;
  readonly campaignId: string;
  /** Saved revision the draft was read against. Confirming checks the restriction did not change since. */
  readonly revision: number;
  readonly createdAt: string;
  readonly createdBy: string;
  readonly via: 'rovo' | 'workbench';
  readonly state: 'pending' | 'applied' | 'dismissed';
}

const MAX_DRAFTS = 20;

/**
 * Draft a restriction from an instruction: pasted text, or the newest comment on a work item that names
 * a source in the campaign. Saves the draft for review; never changes the campaign.
 */
export async function draftFromMessage(d: Deps, ctx: Ctx, input: SavedTarget & { issueKey?: string; text?: string; via: StoredDraft['via'] }): Promise<StoredDraft> {
  const s = await requireCampaign(d, ctx, input);
  const key = input.issueKey?.trim().toUpperCase();
  if (key && !/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) throw new UserError('Work item key must look like PROJ-123');
  let source: DraftSource;
  if (key && input.text?.trim() && !await visibleIssue(d.jira, key)) throw new UserError('Work item unavailable.');
  if (input.text?.trim()) source = { text: input.text.trim().slice(0, 2000), ...(key ? { issueKey: key } : {}) };
  else if (key) {
    if (!d.jira) throw new UserError('Jira is not connected in this environment.');
    const comments = await d.jira.comments(key, 5);
    if (!comments.length) throw new UserError(`${key} has no comments to read.`);
    // Newest comment that names a source in this campaign; otherwise the newest comment.
    const named = comments.find((c) => draftRestriction(s.campaign, { text: c.text }, { now: ctx.now() }).asset) ?? comments[0]!;
    source = { text: named.text.slice(0, 2000), issueKey: key, commentId: named.id, author: named.author, created: named.created };
  } else throw new UserError('Give the instruction text or a work item key to read it from.');
  const draft = draftRestriction(s.campaign, source, { now: ctx.now() });
  const stored: StoredDraft = { draft, campaignId: s.campaign.id, revision: s.revision, createdAt: ctx.now(), createdBy: ctx.accountId, via: input.via, state: 'pending' };
  const list = await ownDrafts(d, ctx, s.campaign.id);
  await d.kv.set(draftKey(ctx, s.campaign.id), [stored, ...list.filter((x) => x.draft.id !== draft.id)].slice(0, MAX_DRAFTS));
  await audit(d, ctx, s.campaign.id, 'intake.draft', `${draft.id} from ${source.issueKey ? 'Jira' : 'pasted text'}${draft.questions.length ? ` (${draft.questions.length} open questions)` : ''}`, s.digest, s.digest);
  return stored;
}

const draftKey = (ctx: Ctx, id: string) => `drafts:${id}:${viewerKey(ctx.accountId)}`;

async function ownDrafts(d: Deps, ctx: Ctx, id: string) {
  const list = await d.kv.get<StoredDraft[]>(draftKey(ctx, id))
    ?? await d.kv.get<StoredDraft[]>(`drafts:${id}`) ?? [];
  return list.filter(x => x.createdBy === ctx.accountId && x.campaignId === id);
}

export async function listDrafts(d: Deps, ctx: Ctx, target: SavedTarget): Promise<StoredDraft[]> {
  const s = await requireCampaign(d, ctx, target);
  const out: StoredDraft[] = [];
  for (const row of await ownDrafts(d, ctx, s.campaign.id)) {
    if (await visibleSource(d.jira, row.draft.source)) out.push(row);
  }
  return out;
}

export async function setDraftState(d: Deps, ctx: Ctx, target: SavedTarget, id: string, state: 'applied' | 'dismissed'): Promise<StoredDraft[]> {
  const s = await requireCampaign(d, ctx, target);
  const list = await ownDrafts(d, ctx, s.campaign.id);
  const row = list.find(x => x.draft.id === id);
  if (!row || !await visibleSource(d.jira, row.draft.source)) throw new UserError('Draft not found.');
  if (state === 'applied' && (!row.draft.restriction || !s.campaign.restrictions.some(r =>
    r.id === row.draft.restriction?.id && r.revision === row.draft.restriction.revision &&
    r.evidence?.ref === row.draft.restriction.evidence?.ref))) throw new ConflictError('Save the reviewed restriction before marking it applied.');
  const next = list.map(x => x === row ? { ...x, state } : x);
  await d.kv.set(draftKey(ctx, s.campaign.id), next);
  await audit(d, ctx, s.campaign.id, `intake.${state}`, id, s.digest, s.digest);
  return listDrafts(d, ctx, target);
}
