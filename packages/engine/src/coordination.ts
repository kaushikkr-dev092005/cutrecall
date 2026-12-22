/**
 * Pure planning for Jira coordination and Teamwork Graph reconciliation.
 * I/O lives in the Forge backend; these functions decide what to write and how to recover.
 */
import type { CampaignAnalysis } from './analysis.ts';
import type { RepairPlan } from './repair.ts';
import { inclusiveLabel } from './interval.ts';
import { sha256Text, canonicalJson } from './hash.ts';
import type { Campaign, Person, WorkLink } from './model.ts';

export interface ProposedIssue {
  readonly idempotencyKey: string;
  /** Short token placed in the summary and as a label, so an ambiguous write can be found again. */
  readonly token: string;
  readonly role: 'recall' | 'repair' | 'export' | 'review';
  readonly summary: string;
  readonly description: string;
  readonly assignee?: Person;
  readonly parentRole?: 'recall';
  readonly linkTo: readonly string[];
  readonly subject: string;
}

export interface IncidentProposal {
  readonly incidentRevision: string;
  readonly issues: readonly ProposedIssue[];
  readonly ownershipGaps: readonly string[];
  readonly expectedWrites: number;
}

export function idempotencyKey(installation: string, campaignId: string, incidentRevision: string, action: string, subject: string): string {
  return sha256Text([installation, campaignId, incidentRevision, action, subject].join('\u0000'));
}

export const tokenOf = (key: string): string => `CR-${key.slice(0, 10)}`;

/** Dry-run list of Jira work for an incident. No I/O. */
export function proposeIncident(c: Campaign, a: CampaignAnalysis, plan: RepairPlan, installation: string): IncidentProposal {
  const holds = a.deliveries.filter((d) => d.status === 'hold' || d.status === 'takedown-required' || d.status === 'review-required');
  const incidentRevision = sha256Text(JSON.stringify([a.campaignDigest, plan.solve.chosen])).slice(0, 16);
  const mk = (role: ProposedIssue['role'], subject: string, summary: string, description: string, assignee: Person | undefined, linkTo: string[]): ProposedIssue => {
    const key = idempotencyKey(installation, c.id, incidentRevision, role, subject);
    const token = tokenOf(key);
    return { idempotencyKey: key, token, role, subject, summary: `${summary} [${token}]`, description, ...(assignee ? { assignee } : {}), ...(role === 'recall' ? {} : { parentRole: 'recall' as const }), linkTo };
  };
  const issues: ProposedIssue[] = [];
  if (!holds.length) return { incidentRevision, issues: [], ownershipGaps: [], expectedWrites: 0 };
  const lines = holds.map((d) => `- ${d.delivery.label}: ${d.label}. ${d.headline}. ${d.reasons[0] ?? ''}`);
  issues.push(mk('recall', 'incident', `CutRecall hold: ${holds.length} deliver${holds.length === 1 ? 'y' : 'ies'} in ${c.label}`, `Advisory hold computed by CutRecall. Nothing was published, deleted or taken down.\n\n${lines.join('\n')}\n\nCampaign digest ${a.campaignDigest.slice(0, 16)}.`, a.deliveries[0]?.delivery.owner, holds.map((d) => d.delivery.jira?.key).filter((k): k is string => !!k)));
  for (const x of plan.chosen) {
    const ds = a.deliveries.filter((d) => x.deliveries.includes(d.delivery.id));
    const editor = ds.find((d) => d.delivery.editor)?.delivery.editor;
    issues.push(mk('repair', x.id, `Repair: ${x.label}`, `${x.description}\n\nCovers: ${ds.map((d) => `${d.delivery.label} output ${d.affectedSpans.map(inclusiveLabel).join(', ') || '(side effect)'}`).join('; ')}.\nSide effects: ${x.sideEffects.join('; ') || 'none'}.\nThis is a proposed edit. It is not done until a new export is verified.`, editor, ds.map((d) => d.delivery.jira?.key).filter((k): k is string => !!k)));
  }
  for (const r of plan.reExports.filter((x) => x.startsWith('delivery:'))) {
    const d = a.deliveries.find((y) => `delivery:${y.delivery.id}` === r);
    if (!d) continue;
    issues.push(mk('export', r, `Export and attach new render: ${d.delivery.label}`, `Render ${d.delivery.label} from the corrected timeline and attach the file in CutRecall for verification. A stale export will be refused.`, d.delivery.editor, d.delivery.jira ? [d.delivery.jira.key] : []));
    issues.push(mk('review', r, `Review replacement: ${d.delivery.label}`, `Approve the verified replacement for ${d.delivery.label}. Approval binds the exact timeline, render and schedule you review.`, d.delivery.owner, d.delivery.jira ? [d.delivery.jira.key] : []));
  }
  const ownershipGaps = issues.filter((i) => !i.assignee?.accountId).map((i) => `${i.summary}: ${i.assignee ? `${i.assignee.name} has no Jira account mapped` : 'no owner'}`);
  return { incidentRevision, issues, ownershipGaps, expectedWrites: issues.length + issues.reduce((n, i) => n + i.linkTo.length + (i.parentRole ? 1 : 0), 0) };
}

export type LedgerState = 'pending' | 'created' | 'failed';
export interface LedgerEntry {
  readonly key: string;
  readonly state: LedgerState;
  readonly remoteKey?: string;
  readonly at: string;
  readonly attempts: number;
  readonly error?: string;
}

export type WriteDecision =
  | { readonly kind: 'skip'; readonly remoteKey: string; readonly why: string }
  | { readonly kind: 'create' }
  | { readonly kind: 'adopt'; readonly remoteKey: string; readonly why: string }
  | { readonly kind: 'manual'; readonly why: string; readonly candidates: readonly string[] };

/**
 * Decide whether to create a work item, given the ledger entry and a search for the token.
 * A pending entry means a previous attempt may have succeeded remotely (for example a timeout
 * after creation), so the remote search is authoritative before any new write.
 */
export function decideWrite(entry: LedgerEntry | undefined, remoteMatches: readonly string[]): WriteDecision {
  if (entry?.state === 'created' && entry.remoteKey) return { kind: 'skip', remoteKey: entry.remoteKey, why: 'already created by an earlier attempt' };
  if (remoteMatches.length === 1) return { kind: 'adopt', remoteKey: remoteMatches[0]!, why: 'found the work item an interrupted attempt created' };
  if (remoteMatches.length > 1) return { kind: 'manual', why: 'more than one work item carries this token', candidates: remoteMatches };
  // A search miss may be indexing lag or lost permissions. Only retry a known rejection.
  if (entry?.state === 'pending') return { kind: 'manual', candidates: [], why: 'Creation is unconfirmed. Wait for indexing or reconcile the token in Jira before retrying' };
  return { kind: 'create' };
}

export interface GraphItem {
  readonly ari: string;
  readonly key: string;
  readonly summary?: string;
  readonly status?: string;
  readonly statusCategory?: string;
}

export interface GraphDelta {
  readonly linked: readonly GraphItem[];
  readonly joined: readonly { readonly item: GraphItem; readonly deliveryId: string }[];
  readonly triage: readonly GraphItem[];
  readonly removed: readonly { readonly key: string; readonly deliveryId?: string }[];
  /** Deliveries in analysis scope after this result. */
  readonly scope: readonly string[];
}

/**
 * Reconcile a Teamwork Graph result with the campaign. Linked items mapped to a delivery join the
 * analysis; unmapped ones go to triage; a link that disappears opens reconciliation, never silent clearance.
 */
export function reconcileGraph(c: Campaign, previous: readonly string[], items: readonly GraphItem[], mappings: readonly WorkLink[]): GraphDelta {
  const byKey = new Map(mappings.filter((m) => m.deliveryId).map((m) => [m.issueKey, m.deliveryId!]));
  for (const d of c.deliveries) if (d.jira?.key && !byKey.has(d.jira.key)) byKey.set(d.jira.key, d.id);
  const joined = items.filter((i) => byKey.has(i.key)).map((item) => ({ item, deliveryId: byKey.get(item.key)! }));
  const triage = items.filter((i) => !byKey.has(i.key));
  const now = new Set(items.map((i) => i.key));
  const removed = previous.filter((k) => !now.has(k)).map((key) => ({ key, ...(byKey.get(key) ? { deliveryId: byKey.get(key)! } : {}) }));
  return { linked: items, joined, triage, removed, scope: [...new Set(joined.map((j) => j.deliveryId))].sort() };
}

/** Hash-chained audit event. Integrity check only; not a digital signature. */
export interface AuditEvent {
  readonly seq: number;
  readonly at: string;
  readonly actor: string;
  readonly action: string;
  readonly subject: string;
  readonly priorDigest: string;
  readonly newDigest: string;
  readonly correlationId: string;
  readonly prev: string;
  readonly hash: string;
}

export function chainEvent(prev: AuditEvent | undefined, e: Omit<AuditEvent, 'seq' | 'prev' | 'hash'>): AuditEvent {
  const seq = (prev?.seq ?? 0) + 1;
  const p = prev?.hash ?? '0'.repeat(64);
  const body = { ...e, seq, prev: p };
  return { ...body, hash: sha256Text(canonicalJson(body)) };
}

/**
 * Verify a hash chain, or a window of one. The backend returns only the most recent events, so a
 * window whose first event has seq > 1 is anchored on that event's own `prev`; its hash and every
 * later link are still checked. A chain that claims to start at seq 1 must start from the zero hash.
 * A window proves internal consistency only: it cannot show that events before it are unaltered.
 */
export function verifyChain(events: readonly AuditEvent[]): { ok: boolean; brokenAt?: number } {
  const genesis = '0'.repeat(64);
  let prev: string | undefined;
  let seq: number | undefined;
  for (const ev of events) {
    const { hash, ...body } = ev;
    if (!Number.isSafeInteger(ev.seq) || ev.seq < 1) return { ok: false, brokenAt: ev.seq };
    if (prev === undefined) {
      if (ev.seq === 1 && ev.prev !== genesis) return { ok: false, brokenAt: ev.seq };
    } else if (ev.prev !== prev || ev.seq !== (seq as number) + 1) return { ok: false, brokenAt: ev.seq };
    if (typeof ev.prev !== 'string' || sha256Text(canonicalJson(body)) !== hash) return { ok: false, brokenAt: ev.seq };
    prev = hash;
    seq = ev.seq;
  }
  return { ok: true };
}
