/**
 * Policy sources bound to Confluence page revisions (R04). Pages are read as the signed-in user,
 * through the ConfluencePort. Page text is returned live to a user who can read the page and is never
 * stored: stored checks hold only ids, versions, states and digests. A rule is never replaced here;
 * the producer confirms the structured rule in the workbench and saves it as a normal revision.
 *
 * Contract-tested with fakes only. The live Confluence integration is unverified.
 */
import {
  analyzeCampaign,
  confluenceBound,
  digestOf,
  MAX_PASSAGE,
  MIN_PASSAGE,
  normalizePolicyText,
  passageOccurrences,
  policyBindingKey,
  policyDependents,
  reviewDiff,
  type Campaign,
  type CampaignAnalysis,
  type PolicyDependent,
  type PolicyDiff,
  type PolicyEvidence,
  type PolicySourceState,
  type Restriction,
  type Span,
} from '../packages/engine/src/index.ts';
import { UserError, type ConfluenceRead, type Ctx } from './ports.ts';
import { audit, requireCampaign, type Deps, type SavedTarget } from './service.ts';

const NOT_CONNECTED = 'Confluence not connected. CutRecall is installed for Jira only, or the Confluence page scope is not granted on this site.';
const NOT_ACCESSIBLE = 'That page is not accessible to you. Ask the page owner for access; no page content was read.';
const UNAVAILABLE = 'Confluence did not answer. Try again in a moment.';

export interface BindInput {
  readonly restrictionId: string;
  /** A page ID, or a pasted page link containing /pages/<id>. */
  readonly pageId: string;
  /** The passage the producer selected on the page. */
  readonly passage: string;
}

export type BindResult =
  | {
      readonly state: 'proposed';
      readonly restrictionId: string;
      readonly page: { readonly id: string; readonly title: string; readonly version: number; readonly lastModified: string; readonly link?: string };
      /** Exactly what will be stored on the restriction once the producer confirms and saves. */
      readonly evidence: PolicyEvidence;
      /** The current structured rule, for the producer to confirm or edit. Never derived from page text. */
      readonly rule: { readonly span: Span; readonly before?: string; readonly notBefore?: string; readonly revision: number };
    }
  | { readonly state: 'not-connected' | 'not-accessible' | 'unavailable'; readonly message: string };

export interface PolicyCheckRow {
  readonly restrictionId: string;
  readonly label: string;
  readonly pageId: string;
  readonly boundVersion: number | null;
  readonly state: PolicySourceState;
  /** Present only when the user can read the page now. */
  readonly currentVersion?: number;
  readonly title?: string;
  readonly lastModified?: string;
  readonly link?: string;
  readonly diff?: PolicyDiff;
}

export interface PolicyCheckResult {
  readonly campaignId: string;
  readonly revision: number;
  readonly checkedAt: string;
  /** not-needed: the campaign has no Confluence-bound restriction, so nothing was read. */
  readonly connection: 'connected' | 'not-connected' | 'not-needed';
  readonly rows: readonly PolicyCheckRow[];
  /** Deliveries whose findings depend on a restriction that needs policy review. */
  readonly dependents: readonly PolicyDependent[];
}

/** Per-viewer stored check. No page text, titles or passages. */
export interface StoredPolicyCheck {
  readonly campaignId: string;
  readonly revision: number;
  readonly digest: string;
  readonly checkedAt: string;
  readonly rows: readonly { readonly restrictionId: string; readonly pageId: string; readonly boundVersion: number | null; readonly state: PolicySourceState; readonly currentVersion?: number }[];
}

/** Campaign-level review record used by the release gate. Keyed by binding digest; states only. */
interface ReviewRecord {
  readonly entries: Readonly<Record<string, { readonly restrictionId: string; readonly state: PolicySourceState; readonly at: string }>>;
}

const checkKey = (campaignId: string, ctx: Ctx) => `policycheck:${campaignId}:${digestOf(ctx.accountId)}`;
const reviewKey = (campaignId: string) => `policyreview:${campaignId}`;
const DAY = 24 * 60 * 60_000;

function pageIdOf(input: string): string {
  const s = String(input ?? '').trim();
  const id = /^\d{1,20}$/.test(s) ? s : s.match(/^https:\/\/[^\s/]+\/wiki\/[^\s]*\/pages\/(\d{1,20})(?:[/?#][^\s]*)?$/)?.[1];
  if (!id) throw new UserError('Enter the Confluence page ID (a number) or paste the page link.');
  return id;
}

function refusal(r: Exclude<ConfluenceRead, { state: 'ok' }>): Extract<BindResult, { message: string }> {
  return r.state === 'not-connected' ? { state: r.state, message: NOT_CONNECTED }
    : r.state === 'not-accessible' ? { state: r.state, message: NOT_ACCESSIBLE }
      : { state: r.state, message: UNAVAILABLE };
}

async function record(d: Deps, campaignId: string, rows: readonly { binding: string; restrictionId: string; state: PolicySourceState }[], at: string, keep: ReadonlySet<string>) {
  const prior = (await d.kv.get<ReviewRecord>(reviewKey(campaignId)))?.entries ?? {};
  const entries: Record<string, ReviewRecord['entries'][string]> = {};
  // Bound the record: keep live bindings, and recent proposals that may still be saved.
  for (const [k, v] of Object.entries(prior)) if (keep.has(k) || Date.parse(at) - Date.parse(v.at) < DAY) entries[k] = v;
  for (const r of rows) entries[r.binding] = { restrictionId: r.restrictionId, state: r.state, at };
  await d.kv.set(reviewKey(campaignId), { entries } satisfies ReviewRecord);
}

/**
 * Re-read a page as the user and propose evidence for one restriction. The passage must appear exactly
 * once on the current version. Nothing in the campaign changes until the producer confirms and saves.
 */
export async function bindPolicySource(d: Deps, ctx: Ctx, target: SavedTarget, input: BindInput): Promise<BindResult> {
  const s = await requireCampaign(d, ctx, target);
  const r = s.campaign.restrictions.find((x) => x.id === input?.restrictionId);
  if (!r) throw new UserError('Choose a restriction from the saved campaign.');
  const pageId = pageIdOf(input.pageId);
  const passage = normalizePolicyText(String(input.passage ?? ''));
  if (passage.length < MIN_PASSAGE || passage.length > MAX_PASSAGE) throw new UserError(`Select a passage of ${MIN_PASSAGE} to ${MAX_PASSAGE} characters from the page.`);
  if (!d.confluence) return refusal({ state: 'not-connected' });
  const read = await d.confluence.page(pageId);
  if (read.state !== 'ok') return refusal(read);
  const page = read.page;
  const n = passageOccurrences(page.text, passage);
  if (n === 0) throw new UserError(`That passage is not on the current version (v${page.version}) of the page. Copy it again from the page as it reads now.`);
  if (n > 1) throw new UserError(`That passage appears ${n} times on the page. Select a longer passage so it identifies one rule.`);
  const link = page.link && /^https:\/\/[^\s"'<>]+$/.test(page.link) ? page.link : undefined;
  const evidence: PolicyEvidence = { kind: 'confluence', ref: page.id, revision: String(page.version), excerpt: passage, ...(link ? { link } : {}) };
  // Binding is itself a fresh read: once saved, this binding counts as checked now.
  const binding = policyBindingKey({ ...r, evidence })!;
  await record(d, s.campaign.id, [{ binding, restrictionId: r.id, state: 'current' }], ctx.now(), new Set(confluenceBound(s.campaign).map((x) => policyBindingKey(x)!)));
  await audit(d, ctx, s.campaign.id, 'policy.bind', `${r.id}: page ${page.id} v${page.version} proposed`, s.digest, s.digest);
  return {
    state: 'proposed',
    restrictionId: r.id,
    page: { id: page.id, title: page.title, version: page.version, lastModified: page.lastModified, ...(link ? { link } : {}) },
    evidence,
    rule: { span: r.span, ...(r.before ? { before: r.before } : {}), ...(r.notBefore ? { notBefore: r.notBefore } : {}), revision: r.revision },
  };
}

async function checkOne(d: Deps, r: Restriction): Promise<{ row: PolicyCheckRow; disconnected: boolean }> {
  const e = r.evidence!;
  const bound = e.revision && /^\d{1,9}$/.test(e.revision) ? Number(e.revision) : null;
  const base = { restrictionId: r.id, label: r.label, pageId: e.ref, boundVersion: bound };
  const passage = normalizePolicyText(e.excerpt ?? '');
  if (!d.confluence) return { row: { ...base, state: 'unverified' }, disconnected: true };
  if (!/^\d{1,20}$/.test(e.ref) || bound === null || passage.length < MIN_PASSAGE) return { row: { ...base, state: 'unverified' }, disconnected: false };
  const cur = await d.confluence.page(e.ref);
  if (cur.state === 'not-accessible') return { row: { ...base, state: 'not-accessible' }, disconnected: false };
  if (cur.state !== 'ok') return { row: { ...base, state: 'unverified' }, disconnected: cur.state === 'not-connected' };
  const page = cur.page;
  const seen = { currentVersion: page.version, title: page.title, lastModified: page.lastModified, ...(page.link && /^https:\/\//.test(page.link) ? { link: page.link } : {}) };
  if (page.version === bound) {
    if (passageOccurrences(page.text, passage) > 0) return { row: { ...base, ...seen, state: 'current' }, disconnected: false };
    return { row: { ...base, ...seen, state: 'passage-missing', diff: reviewDiff(passage, page.text, passage) }, disconnected: false };
  }
  // The reviewed version, read as the same user, gives the old surroundings. Fall back to the passage.
  const old = await d.confluence.page(e.ref, bound);
  const diff = reviewDiff(old.state === 'ok' ? old.page.text : passage, page.text, passage);
  return { row: { ...base, ...seen, state: diff.passageFound ? 'version-changed' : 'passage-missing', diff }, disconnected: false };
}

/**
 * Re-read every Confluence-bound restriction's page as the current user. Stores a text-free result per
 * viewer and per binding, writes an audit event, and returns the deliveries that depend on a source
 * needing review. Never changes the campaign.
 */
export async function checkPolicySources(d: Deps, ctx: Ctx, target: SavedTarget): Promise<PolicyCheckResult> {
  const s = await requireCampaign(d, ctx, target);
  const bound = confluenceBound(s.campaign);
  const checkedAt = ctx.now();
  if (!bound.length) return { campaignId: s.campaign.id, revision: s.revision, checkedAt, connection: 'not-needed', rows: [], dependents: [] };
  const rows: PolicyCheckRow[] = [];
  let disconnected = false;
  for (const r of bound) {
    const out = await checkOne(d, r);
    rows.push(out.row);
    disconnected ||= out.disconnected;
  }
  const states = new Map(rows.map((r) => [r.restrictionId, r.state]));
  const dependents = policyDependents(s.campaign, analyzeCampaign(s.campaign), states);
  const stored: StoredPolicyCheck = {
    campaignId: s.campaign.id, revision: s.revision, digest: s.digest, checkedAt,
    rows: rows.map((r) => ({ restrictionId: r.restrictionId, pageId: r.pageId, boundVersion: r.boundVersion, state: r.state, ...(r.currentVersion !== undefined ? { currentVersion: r.currentVersion } : {}) })),
  };
  await d.kv.set(checkKey(s.campaign.id, ctx), stored);
  const keys = new Set(bound.map((r) => policyBindingKey(r)!));
  await record(d, s.campaign.id, bound.map((r) => ({ binding: policyBindingKey(r)!, restrictionId: r.id, state: states.get(r.id)! })), checkedAt, keys);
  await audit(d, ctx, s.campaign.id, 'policy.check', rows.map((r) => `${r.restrictionId} ${r.state}`).join('; '), s.digest, s.digest);
  return { campaignId: s.campaign.id, revision: s.revision, checkedAt, connection: disconnected ? 'not-connected' : 'connected', rows, dependents };
}

/** The signed-in viewer's own latest stored check for the pinned revision. Never another viewer's. */
export async function lastPolicyCheck(d: Deps, ctx: Ctx, target: SavedTarget): Promise<StoredPolicyCheck | null> {
  const s = await requireCampaign(d, ctx, target);
  const stored = await d.kv.get<StoredPolicyCheck>(checkKey(s.campaign.id, ctx));
  return stored && stored.campaignId === s.campaign.id ? stored : null;
}

/**
 * Release-decision hook. For a saved campaign, which deliveries depend on a Confluence-bound restriction
 * whose latest check (by anyone, for the same binding) was not current, or which has not been checked
 * within `maxAgeMs` (default 24 hours). Reads no page and holds no page text. A campaign without
 * Confluence bindings returns nothing and reads nothing.
 *
 * Integrator note: in service.ts gateCheck, after `g` is computed (import withPolicyReview from the engine):
 *   const review = await policyReviewFor(d, s, { now: ctx.now() });
 *   const gated = withPolicyReview(g, review.dependents); // then audit and return `gated` instead of `g`
 */
export async function policyReviewFor(
  d: Deps,
  saved: { readonly campaign: Campaign },
  opts: { readonly now: string; readonly maxAgeMs?: number; readonly analysis?: CampaignAnalysis },
): Promise<{ dependents: PolicyDependent[]; states: Record<string, PolicySourceState> }> {
  const bound = confluenceBound(saved.campaign);
  if (!bound.length) return { dependents: [], states: {} };
  const entries = (await d.kv.get<ReviewRecord>(reviewKey(saved.campaign.id)))?.entries ?? {};
  const now = Date.parse(opts.now);
  const maxAge = opts.maxAgeMs ?? DAY;
  const states: Record<string, PolicySourceState> = {};
  for (const r of bound) {
    const e = entries[policyBindingKey(r)!];
    const age = e ? now - Date.parse(e.at) : NaN;
    states[r.id] = !e || !Number.isFinite(age) || age < 0 || age > maxAge ? 'not-checked' : e.state;
  }
  const a = opts.analysis ?? analyzeCampaign(saved.campaign);
  return { dependents: policyDependents(saved.campaign, a, new Map(Object.entries(states))), states };
}
