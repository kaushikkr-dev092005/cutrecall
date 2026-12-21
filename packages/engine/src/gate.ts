/**
 * Release Gate: the decision a Jira workflow validator enforces when someone moves a delivery's
 * work item to Published. Pure: the Forge function loads the saved campaign and calls this.
 */
import { analyzeCampaign, deliveryFindings, type CampaignAnalysis, type DeliveryAnalysis } from './analysis.ts';
import { assetKey, type Campaign, type Delivery, type WorkLink } from './model.ts';
import { inclusiveLabel, union } from './interval.ts';
import { describeInstant, parseInstant } from './time.ts';

export const CLEARANCE_VALUES = ['Clear', 'Published', 'Hold', 'Takedown required', 'Review required', 'Stale export', 'Awaiting render', 'Awaiting approval', 'Not tracked'] as const;
export type Clearance = (typeof CLEARANCE_VALUES)[number];

const BLOCKING: ReadonlySet<Clearance> = new Set(['Hold', 'Takedown required', 'Review required', 'Stale export', 'Awaiting render', 'Awaiting approval']);

/** The short status written to the "Release clearance" field, so boards and JQL can see it. */
export function clearanceOf(d: DeliveryAnalysis): Clearance {
  switch (d.status) {
    case 'hold':
      return 'Hold';
    case 'takedown-required':
      return 'Takedown required';
    case 'review-required':
      return 'Review required';
    case 'replacement-awaiting-verification':
      return d.verification.state === 'stale' ? 'Stale export' : 'Awaiting render';
    case 'awaiting-approval':
      return 'Awaiting approval';
    case 'published':
      return 'Published';
    case 'ready-under-checked-rules':
    case 'no-matching-restriction':
      return 'Clear';
  }
}

/**
 * The campaign as an authoritative decision must see it: without the workbench's "Simulate as of"
 * clock. A simulated clock can mark a delivery published (skipping render, approval and early-release
 * checks), so the gate, the Release clearance field and proposed Jira work never use it.
 */
export function withoutSimulation(c: Campaign): Campaign {
  if (!('asOf' in c)) return c;
  const { asOf: _simulated, ...rest } = c;
  return rest;
}

/** Deliveries a work item stands for: its own Jira link, or a confirmed mapping. */
export function deliveriesForIssue(c: Campaign, issueKey: string, mappings: readonly WorkLink[] = []): Delivery[] {
  const mapped = new Set(mappings.filter((m) => m.issueKey === issueKey && m.deliveryId).map((m) => m.deliveryId!));
  return c.deliveries.filter((d) => d.jira?.key === issueKey || mapped.has(d.id));
}

export interface GateLine {
  readonly deliveryId: string;
  readonly label: string;
  readonly clearance: Clearance;
  readonly blocks: boolean;
  readonly reason: string;
  /** Present when the attached render is bound by SHA-256 to a manifest but its frames were never decoded. */
  readonly renderNote?: string;
}

/** Manifests and media reports are self-declared. Say plainly when nothing was decoded. */
export const HASH_BOUND_NOTE = "render is hash-bound only: its SHA-256 matches a render manifest, but its frames were not decoded, so its content is the manifest's claim";

export interface GateDecision {
  readonly allow: boolean;
  /** Shown by Jira when the transition is refused. */
  readonly message: string;
  readonly lines: readonly GateLine[];
  readonly checkedAt: string;
}

function liftText(c: Campaign, d: DeliveryAnalysis): string {
  const parts = new Set<string>();
  for (const f of d.violations) {
    const r = c.restrictions.find((x) => x.id === f.restrictionId);
    if (!r) continue;
    if (r.before) {
      const t = describeInstant(parseInstant(r.before), d.delivery.zone);
      parts.add(`${r.label} lifts ${t.local} (${t.utc.slice(11, 16)} UTC)`);
    } else if (r.notBefore) parts.add(`${r.label} has applied since ${describeInstant(parseInstant(r.notBefore), d.delivery.zone).local} with no lift time`);
    else parts.add(`${r.label} has no lift time`);
  }
  return [...parts].join('; ');
}

function frameText(c: Campaign, d: DeliveryAnalysis): string {
  const v = d.violations.filter((f) => f.certainty === 'exact');
  const src = v.map((f) => {
    const r = c.restrictions.find((x) => x.id === f.restrictionId);
    return `${r ? assetKey(r.asset) : f.restrictionId} frames ${f.sourceFrames.map(inclusiveLabel).join(', ') || '?'}`;
  });
  return `output frames ${union(v.flatMap((f) => f.outputSpans)).map(inclusiveLabel).join(', ')} show ${[...new Set(src)].join(' and ')}`;
}

function lineFor(c: Campaign, a: CampaignAnalysis, d: DeliveryAnalysis, now: string): GateLine {
  const clearance = clearanceOf(d);
  const name = d.delivery.label;
  let reason: string;
  switch (clearance) {
    case 'Hold':
      reason = `${name} is on Hold: ${frameText(c, d)}. ${liftText(c, d)}. Repair the cut or reschedule it in CutRecall before publishing.`;
      break;
    case 'Takedown required':
      reason = `${name} is already public and ${frameText(c, d)}. Take it down or replace it; do not mark it published again.`;
      break;
    case 'Review required':
      reason = `${name} needs review: ${d.headline}. Resolve it in CutRecall before publishing.`;
      break;
    case 'Stale export':
      reason = `${name} has a stale export attached: ${d.verification.message} Attach the render of the current timeline.`;
      break;
    case 'Awaiting render':
      reason = `${name}: ${d.verification.label}. Attach and verify the rendered file before publishing.`;
      break;
    case 'Awaiting approval':
      reason = `${name} needs ${d.approvals.missing.join(', ')} approval of the verified render before publishing.`;
      break;
    default:
      reason = `${name}: ${d.headline}.`;
  }
  let blocks = BLOCKING.has(clearance);
  // Publishing earlier or later than planned is publishing now: check the restriction at this instant too.
  if (!blocks && !d.published && parseInstant(now) !== parseInstant(d.delivery.publishAt)) {
    const early = deliveryFindings(a.index, d.delivery, {}, now).filter((f) => f.policy.applies && f.certainty === 'exact');
    if (early.length) {
      blocks = true;
      const out = union(early.flatMap((f) => f.outputSpans)).map(inclusiveLabel).join(', ');
      const planned = describeInstant(parseInstant(d.delivery.publishAt), d.delivery.zone).local;
      reason = `${name} is planned for ${planned}. Publishing it now would show restricted frames at output ${out} while the restriction still applies. Wait for the planned time or repair the cut.`;
    }
  }
  if (d.verification.state === 'hash-bound') return { deliveryId: d.delivery.id, label: name, clearance, blocks, reason: `${reason} The ${HASH_BOUND_NOTE}.`, renderNote: HASH_BOUND_NOTE };
  return { deliveryId: d.delivery.id, label: name, clearance, blocks, reason };
}

/** Decide whether the work item may move to Published. */
export function releaseGate(c: Campaign, issueKey: string, o: { now: string; mappings?: readonly WorkLink[]; analysis?: CampaignAnalysis }): GateDecision {
  parseInstant(o.now);
  const ds = deliveriesForIssue(c, issueKey, o.mappings);
  if (!ds.length) return { allow: true, message: `${issueKey} is not linked to a CutRecall delivery.`, lines: [], checkedAt: o.now };
  // Real time only. An analysis made under a simulated clock is discarded, never trusted.
  const live = withoutSimulation(c);
  const planning = o.analysis && o.analysis.index.campaign.asOf === undefined && !o.analysis.deliveries.some((x) => x.published);
  const a = planning ? o.analysis! : analyzeCampaign(live);
  const lines = ds.map((d) => lineFor(live, a, a.deliveries.find((x) => x.delivery.id === d.id)!, o.now));
  const blocking = lines.filter((l) => l.blocks);
  if (!blocking.length) return { allow: true, message: lines.map((l) => `${l.label}: ${l.clearance}${l.renderNote ? ` (${l.renderNote})` : ''}`).join('; '), lines, checkedAt: o.now };
  const text = `CutRecall release gate: ${blocking.map((l) => l.reason).join(' ')}`;
  return { allow: false, message: text.length > 1500 ? text.slice(0, 1497) + '…' : text, lines, checkedAt: o.now };
}

/** What the gate would say for every delivery, linked or not. Used to preview the gate in the workbench. */
export function previewGate(c: Campaign, now: string, analysis?: CampaignAnalysis): GateLine[] {
  parseInstant(now);
  const a = analysis ?? analyzeCampaign(c);
  return a.deliveries.map((d) => lineFor(c, a, d, now));
}

/** Clearance value per mapped work item, for the "Release clearance" field. Several deliveries on one item report the most severe. */
export function clearanceByIssue(c: Campaign, a: CampaignAnalysis, mappings: readonly WorkLink[] = []): Map<string, Clearance> {
  const severity = (x: Clearance) => ['Takedown required', 'Hold', 'Review required', 'Stale export', 'Awaiting render', 'Awaiting approval', 'Published', 'Clear', 'Not tracked'].indexOf(x);
  const out = new Map<string, Clearance>();
  const put = (key: string, v: Clearance) => {
    const cur = out.get(key);
    if (!cur || severity(v) < severity(cur)) out.set(key, v);
  };
  for (const d of a.deliveries) {
    const v = clearanceOf(d);
    if (d.delivery.jira?.key) put(d.delivery.jira.key, v);
    for (const m of mappings) if (m.deliveryId === d.delivery.id) put(m.issueKey, v);
  }
  return out;
}
