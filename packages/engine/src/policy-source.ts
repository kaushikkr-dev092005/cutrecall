/**
 * Policy sources bound to a Confluence page revision. Pure helpers: the backend reads pages as the
 * signed-in user; this module decides which release decisions depend on a source that needs review.
 * The structured rule (frames, lift time) is always entered or confirmed by a person, never derived
 * from page text.
 */
import type { CampaignAnalysis } from './analysis.ts';
import type { GateDecision, GateLine } from './gate.ts';
import { digestOf } from './hash.ts';
import { inclusiveLabel, type Span } from './interval.ts';
import { assetKey, type Campaign, type PolicyEvidence, type Restriction } from './model.ts';
import { parseInstant } from './time.ts';

/** Outcome of re-reading one bound policy page as one viewer. */
export type PolicySourceState =
  | 'current'
  | 'version-changed'
  | 'passage-missing'
  | 'not-accessible'
  | 'unverified'
  | 'not-checked';

export const POLICY_STATE_TEXT: Record<PolicySourceState, string> = {
  current: 'policy page unchanged',
  'version-changed': 'the policy page has a newer version',
  'passage-missing': 'the confirmed passage is no longer on the policy page',
  'not-accessible': 'the policy page is not accessible to the person who last checked it',
  unverified: 'the policy page could not be checked',
  'not-checked': 'the policy page has not been checked recently',
};

export const MIN_PASSAGE = 12;
export const MAX_PASSAGE = 2000;

/** Compare text the way a person reads it: collapse whitespace, unify quotes and non-breaking spaces. */
export function normalizePolicyText(s: string): string {
  return s
    .normalize('NFC')
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033]/g, '"')
    .replace(/[\u00a0\u2007\u202f\s]+/g, ' ')
    .trim();
}

export function passageOccurrences(text: string, passage: string): number {
  const t = normalizePolicyText(text);
  const p = normalizePolicyText(passage);
  if (!p) return 0;
  let n = 0;
  for (let i = t.indexOf(p); i >= 0; i = t.indexOf(p, i + 1)) n++;
  return n;
}

export interface PolicyDiff {
  /** The passage and its surroundings in the reviewed version (or the confirmed passage alone). */
  readonly before: string;
  /** The corresponding region of the current version. Empty when it cannot be located. */
  readonly after: string;
  /** The confirmed passage still appears, word for word, in the current version. */
  readonly passageFound: boolean;
  readonly truncated: boolean;
}

const CAP = 1200;

function clip(t: string, a: number, b: number): { text: string; truncated: boolean } {
  const start = Math.max(0, Math.min(a, t.length));
  let end = Math.max(start, Math.min(b, t.length));
  let truncated = false;
  if (end - start > CAP) {
    end = start + CAP;
    truncated = true;
  }
  return { text: `${start > 0 ? '…' : ''}${t.slice(start, end)}${end < t.length ? '…' : ''}`, truncated };
}

/**
 * A review diff of the passage's surroundings between the reviewed and the current version. When the
 * passage was edited, the changed region is located from the unchanged text before and after it.
 */
export function reviewDiff(oldText: string, newText: string, passage: string, context = 160): PolicyDiff {
  const o = normalizePolicyText(oldText);
  const n = normalizePolicyText(newText);
  const p = normalizePolicyText(passage);
  const inOld = p ? o.indexOf(p) : -1;
  const inNew = p ? n.indexOf(p) : -1;
  const before = inOld >= 0 ? clip(o, inOld - context, inOld + p.length + context) : { text: p, truncated: false };
  if (inNew >= 0) {
    const after = clip(n, inNew - context, inNew + p.length + context);
    return { before: before.text, after: after.text, passageFound: true, truncated: before.truncated || after.truncated };
  }
  if (inOld < 0) return { before: before.text, after: '', passageFound: false, truncated: before.truncated };
  // Longest common prefix and suffix bound the edited region.
  let pre = 0;
  const max = Math.min(o.length, n.length);
  while (pre < max && o[pre] === n[pre]) pre++;
  let suf = 0;
  while (suf < max - pre && o[o.length - 1 - suf] === n[n.length - 1 - suf]) suf++;
  const delta = n.length - o.length;
  const a = Math.max(0, inOld - context);
  const b = Math.min(o.length, inOld + p.length + context);
  const start = a <= pre ? a : a >= o.length - suf ? a + delta : pre;
  const end = b >= o.length - suf ? b + delta : b <= pre ? b : n.length - suf;
  const after = clip(n, start, Math.max(start, end));
  return { before: before.text, after: after.text, passageFound: false, truncated: before.truncated || after.truncated };
}

/** Restrictions whose policy evidence is a Confluence passage. */
export function confluenceBound(c: Campaign): Restriction[] {
  return c.restrictions.filter((r) => r.evidence?.kind === 'confluence');
}

/**
 * Stable key of one binding: restriction, page, reviewed version and passage. Contains no page text,
 * so a stored check can say which binding it covered without keeping the passage.
 */
export function policyBindingKey(r: Restriction): string | null {
  const e = r.evidence;
  if (e?.kind !== 'confluence') return null;
  return digestOf(['policy-binding', r.id, e.ref, e.revision ?? '', normalizePolicyText(e.excerpt ?? '')]);
}

/** Validate a proposed Confluence binding and apply it with the rule the producer confirmed. */
export function bindPolicyEvidence(
  c: Campaign,
  restrictionId: string,
  evidence: PolicyEvidence,
  rule: { readonly span?: Span; readonly before?: string | null; readonly notBefore?: string | null },
  confirmedBy: string,
): Campaign {
  const r = c.restrictions.find((x) => x.id === restrictionId);
  if (!r) throw new Error(`Unknown restriction ${restrictionId}`);
  if (evidence.kind !== 'confluence') throw new Error('Only a Confluence passage can be bound here.');
  if (!/^\d{1,20}$/.test(evidence.ref)) throw new Error('The Confluence page ID must be a number.');
  if (!evidence.revision || !/^\d{1,9}$/.test(evidence.revision)) throw new Error('The reviewed page version is missing.');
  const passage = normalizePolicyText(evidence.excerpt ?? '');
  if (passage.length < MIN_PASSAGE || passage.length > MAX_PASSAGE) throw new Error(`Select a passage of ${MIN_PASSAGE} to ${MAX_PASSAGE} characters.`);
  if (evidence.link !== undefined && !/^https:\/\/[^\s"'<>]+$/.test(evidence.link)) throw new Error('The page link must be an https address.');
  if (!confirmedBy.trim()) throw new Error('Name the person confirming the rule.');
  const span = rule.span ?? r.span;
  const asset = c.assets.find((a) => assetKey(a) === assetKey(r.asset));
  if (!Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end) || span.end <= span.start ||
      (asset && (span.start < asset.available.start || span.end > asset.available.end))) {
    throw new Error(`Frames must lie within ${asset ? inclusiveLabel(asset.available) : 'the source'}.`);
  }
  const before = rule.before === undefined ? r.before : rule.before ?? undefined;
  const notBefore = rule.notBefore === undefined ? r.notBefore : rule.notBefore ?? undefined;
  if (before) parseInstant(before);
  if (notBefore) parseInstant(notBefore);
  const ruleChanged = span.start !== r.span.start || span.end !== r.span.end || before !== r.before || notBefore !== r.notBefore;
  const { before: _b, notBefore: _n, evidence: _e, ...rest } = r;
  const next: Restriction = {
    ...rest,
    span,
    ...(before ? { before } : {}),
    ...(notBefore ? { notBefore } : {}),
    evidence: { kind: 'confluence', ref: evidence.ref, revision: evidence.revision, excerpt: passage, ...(evidence.link ? { link: evidence.link } : {}) },
    confirmedBy,
    revision: ruleChanged ? r.revision + 1 : r.revision,
  };
  return { ...c, restrictions: c.restrictions.map((x) => (x.id === restrictionId ? next : x)) };
}

export interface PolicyDependent {
  readonly deliveryId: string;
  readonly label: string;
  readonly restrictions: readonly {
    readonly restrictionId: string;
    readonly label: string;
    readonly state: PolicySourceState;
    /** The restriction applies to this delivery now; otherwise its frames are used outside the window. */
    readonly inWindow: boolean;
  }[];
  readonly reason: string;
}

/**
 * Deliveries whose findings depend on a restriction whose policy source needs review. A finding
 * outside the restriction window counts: a moved lift time can bring it inside. Deliveries that
 * never show the restricted frames are not affected by a changed policy time.
 */
export function policyDependents(
  c: Campaign,
  a: CampaignAnalysis,
  needsReview: ReadonlyMap<string, PolicySourceState> | Iterable<string>,
): PolicyDependent[] {
  const states = new Map<string, PolicySourceState>();
  if (needsReview instanceof Map) {
    for (const [id, s] of needsReview as ReadonlyMap<string, PolicySourceState>) if (s !== 'current') states.set(id, s);
  } else {
    for (const id of needsReview as Iterable<string>) states.set(id, 'version-changed');
  }
  if (!states.size) return [];
  const out: PolicyDependent[] = [];
  for (const d of a.deliveries) {
    const ids = new Set([...d.violations, ...d.outsidePolicy].map((f) => f.restrictionId).filter((id) => states.has(id)));
    if (!ids.size) continue;
    const restrictions = [...ids].map((id) => ({
      restrictionId: id,
      label: c.restrictions.find((r) => r.id === id)?.label ?? id,
      state: states.get(id)!,
      inWindow: d.violations.some((f) => f.restrictionId === id),
    }));
    const why = restrictions.map((r) => `${r.label}: ${POLICY_STATE_TEXT[r.state]}`).join('; ');
    out.push({
      deliveryId: d.delivery.id,
      label: d.delivery.label,
      restrictions,
      reason: `${d.delivery.label}: policy source changed — review. ${why}. Check the policy source in CutRecall and confirm the rule again before publishing.`,
    });
  }
  return out;
}

/** Add policy-review refusals to a gate decision for the dependent deliveries it covers. */
export function withPolicyReview(decision: GateDecision, dependents: readonly PolicyDependent[]): GateDecision {
  const byId = new Map(dependents.map((x) => [x.deliveryId, x]));
  let changed = false;
  const lines: GateLine[] = decision.lines.map((l) => {
    const dep = byId.get(l.deliveryId);
    if (!dep) return l;
    changed = true;
    return { ...l, blocks: true, clearance: l.blocks ? l.clearance : 'Review required', reason: l.blocks ? `${l.reason} ${dep.reason}` : dep.reason };
  });
  if (!changed) return decision;
  const text = `CutRecall release gate: ${lines.filter((l) => l.blocks).map((l) => l.reason).join(' ')}`;
  return { ...decision, allow: false, lines, message: text.length > 1500 ? text.slice(0, 1497) + '…' : text };
}
