import { CampaignIndex, pictureDigest, type LineageIssue } from './graph.ts';
import { traceEdit, reviewItems, resolveFrame, ExposureCache, worst, type PathStep } from './exposure.ts';
import { assetKey, editKey, type Approval, type ApprovalScope, type Campaign, type Certainty, type Delivery, type Person, type Restriction } from './model.ts';
import { policyApplies, type PolicyCheck } from './policy.ts';
import { describeInstant, parseInstant } from './time.ts';
import { type Span, union, totalLength, inclusiveLabel, spanKey } from './interval.ts';
import { verifyRender, type VerificationResult } from './verify.ts';
import { digestOf } from './hash.ts';

export type StatusCode =
  | 'hold'
  | 'takedown-required'
  | 'review-required'
  | 'replacement-awaiting-verification'
  | 'awaiting-approval'
  | 'no-matching-restriction'
  | 'ready-under-checked-rules'
  | 'published';

export const STATUS_LABEL: Record<StatusCode, string> = {
  hold: 'Hold',
  'takedown-required': 'Published: takedown required',
  'review-required': 'Review required',
  'replacement-awaiting-verification': 'Replacement awaiting verification',
  'awaiting-approval': 'Awaiting approval',
  'no-matching-restriction': 'No matching restriction',
  'ready-under-checked-rules': 'Ready under checked rules',
  published: 'Published',
};

export interface Finding {
  readonly id: string;
  readonly restrictionId: string;
  readonly restrictionRevision: number;
  readonly deliveryId: string;
  readonly editKey: string;
  readonly path: readonly PathStep[];
  /** Union of output spans for this occurrence path. */
  readonly outputSpans: readonly Span[];
  /** Camera frames actually sampled at those output frames. */
  readonly sourceFrames: readonly Span[];
  readonly certainty: Certainty;
  readonly policy: PolicyCheck;
  readonly notes: readonly string[];
}

export interface ReviewFinding {
  readonly deliveryId: string;
  readonly path: readonly PathStep[];
  readonly span: Span;
  readonly issue: LineageIssue;
}

export interface ApprovalState {
  readonly required: readonly ApprovalScope[];
  readonly valid: readonly Approval[];
  readonly expired: readonly { readonly approval: Approval; readonly reasons: readonly string[] }[];
  readonly missing: readonly ApprovalScope[];
}

export interface DeliveryAnalysis {
  readonly delivery: Delivery;
  readonly editKey: string;
  readonly status: StatusCode;
  readonly label: string;
  readonly headline: string;
  readonly reasons: readonly string[];
  /** What was checked, so a negative result is never silent. */
  readonly checked: readonly string[];
  readonly violations: readonly Finding[];
  readonly outsidePolicy: readonly Finding[];
  readonly reviews: readonly ReviewFinding[];
  readonly affectedSpans: readonly Span[];
  readonly affectedFrames: number;
  readonly verification: VerificationResult;
  readonly approvals: ApprovalState;
  readonly findingsDigest: string;
  readonly nextOwner?: Person;
  readonly nextAction: string;
  /** True when the as-of clock is at or after the publish time: the file is already public. */
  readonly published: boolean;
  /** The instant restrictions were evaluated at: the publish time, or the as-of time for published deliveries. */
  readonly evaluatedAt: string;
}

export interface CampaignAnalysis {
  readonly campaignDigest: string;
  readonly deliveries: readonly DeliveryAnalysis[];
  readonly lineageIssues: readonly LineageIssue[];
  readonly counts: Readonly<Record<StatusCode, number>>;
  readonly canShip: readonly string[];
  readonly index: CampaignIndex;
}

export interface AnalyzeOptions {
  readonly cache?: ExposureCache;
  readonly requiredApprovals?: readonly ApprovalScope[];
  /** As-of clock (ISO instant with offset). Overrides campaign.asOf. Absent means planning mode: nothing is published yet. */
  readonly asOf?: string;
}

/** The as-of instant in force for an analysis, if any. */
export const asOfOf = (c: Campaign, opts: AnalyzeOptions = {}): string | undefined => opts.asOf ?? c.asOf;

/** A delivery is published once the as-of clock reaches its publish time. */
export function isPublished(d: Delivery, asOf: string | undefined): boolean {
  return asOf !== undefined && parseInstant(d.publishAt) <= parseInstant(asOf);
}

/**
 * Digest of the whole campaign. Edits and media reports are hashed once per immutable object, so
 * re-analysis after a small change re-hashes only what changed.
 */
const objDigest = new WeakMap<object, string>();
const memoDigest = (o: object): string => {
  let d = objDigest.get(o);
  if (!d) objDigest.set(o, (d = digestOf(o)));
  return d;
};
export function campaignDigest(c: Campaign): string {
  return digestOf({ ...c, edits: c.edits.map(memoDigest), mediaReports: c.mediaReports.map(memoDigest) });
}

export function analyzeCampaign(c: Campaign, opts: AnalyzeOptions = {}): CampaignAnalysis {
  const ix = new CampaignIndex(c);
  const deliveries = c.deliveries.map((d) => analyzeDelivery(ix, d, opts));
  const counts = Object.fromEntries(Object.keys(STATUS_LABEL).map((k) => [k, 0])) as Record<StatusCode, number>;
  for (const d of deliveries) counts[d.status]++;
  return {
    campaignDigest: campaignDigest(c),
    deliveries,
    lineageIssues: ix.lineageIssues,
    counts,
    canShip: deliveries.filter((d) => d.status === 'ready-under-checked-rules' || d.status === 'no-matching-restriction').map((d) => d.delivery.id),
    index: ix,
  };
}

/** Findings for one delivery against every restriction, before policy filtering. */
export function deliveryFindings(ix: CampaignIndex, d: Delivery, opts: AnalyzeOptions = {}, publishAtOverride?: string): Finding[] {
  const k = editKey(d.edit);
  const out: Finding[] = [];
  for (const r of ix.campaign.restrictions) {
    const hits = traceEdit(ix, r, k, opts.cache);
    if (!hits.length) continue;
    const policy = policyApplies(r, d, publishAtOverride);
    const byPath = new Map<string, { path: readonly PathStep[]; spans: Span[]; certainty: Certainty; notes: Set<string> }>();
    for (const h of hits) {
      const key = `${h.path.map((s) => `${s.editKey}/${s.occurrenceId}`).join('>')}|${h.certainty}`;
      const g = byPath.get(key) ?? { path: h.path, spans: [], certainty: h.certainty, notes: new Set<string>() };
      g.spans.push(h.span);
      h.notes.forEach((n) => g.notes.add(n));
      g.certainty = worst(g.certainty, h.certainty);
      byPath.set(key, g);
    }
    for (const g of byPath.values()) {
      const outputSpans = union(g.spans);
      out.push({
        id: digestOf([r.id, r.revision, d.id, k, g.path.map((s) => s.occurrenceId), outputSpans]).slice(0, 16),
        restrictionId: r.id,
        restrictionRevision: r.revision,
        deliveryId: d.id,
        editKey: k,
        path: g.path,
        outputSpans,
        sourceFrames: sourceFramesFor(ix, k, outputSpans, r),
        certainty: g.certainty,
        policy,
        notes: [...g.notes],
      });
    }
  }
  return out;
}

/** Resolve each output frame back to the camera frame actually shown (capped for very long spans). */
function sourceFramesFor(ix: CampaignIndex, k: string, spans: readonly Span[], r: Restriction): Span[] {
  const frames: Span[] = [];
  let budget = 50_000;
  const target = assetKey(r.asset);
  for (const s of spans)
    for (let f = s.start; f < s.end && budget-- > 0; f++) {
      const t = resolveFrame(ix, k, f);
      if (t.kind === 'asset' && t.asset === target) frames.push({ start: t.frame, end: t.frame + 1 });
    }
  return union(frames);
}

function analyzeDelivery(ix: CampaignIndex, d: Delivery, opts: AnalyzeOptions): DeliveryAnalysis {
  const k = editKey(d.edit);
  const edit = ix.edit(k);
  const checked: string[] = [];
  const reasons: string[] = [];
  const asOf = asOfOf(ix.campaign, opts);
  const published = isPublished(d, asOf);
  // A published file stays public, so restrictions are evaluated now (the as-of instant), not at release.
  const evaluatedAt = published ? asOf! : d.publishAt;
  if (!edit) {
    const verification = verifyRender(ix, d);
    return {
      delivery: d,
      editKey: k,
      status: 'review-required',
      label: STATUS_LABEL['review-required'],
      headline: `Timeline ${k} is not loaded`,
      reasons: [`Delivery points at ${k}, which has not been imported.`],
      checked: [],
      violations: [],
      outsidePolicy: [],
      reviews: [],
      affectedSpans: [],
      affectedFrames: 0,
      verification,
      approvals: { required: [], valid: [], expired: [], missing: [] },
      findingsDigest: '',
      nextAction: 'Import the timeline for this delivery',
      published,
      evaluatedAt,
    };
  }
  const findings = deliveryFindings(ix, d, opts, published ? asOf : undefined);
  // For a published file, also note whether it went out while a restriction applied.
  const atRelease = published ? deliveryFindings(ix, d, opts).filter((f) => f.policy.applies && f.certainty === 'exact') : [];
  const violations = findings.filter((f) => f.policy.applies);
  const outsidePolicy = findings.filter((f) => !f.policy.applies);
  const reviews: ReviewFinding[] = reviewItems(ix, k).map((r) => ({ deliveryId: d.id, ...r }));
  if (d.jira?.removed)
    reviews.push({ deliveryId: d.id, path: [], span: { start: 0, end: 0 }, issue: { code: 'identity-unresolved', subject: d.jira.key, message: `Jira link ${d.jira.key} is no longer visible in the campaign. Check access and reconcile before clearing` } });
  const exactViolations = violations.filter((f) => f.certainty === 'exact');
  const uncertainViolations = violations.filter((f) => f.certainty !== 'exact');
  const affectedSpans = union(violations.flatMap((f) => f.outputSpans));
  const affectedFrames = totalLength(affectedSpans);

  const used = new Set<string>();
  collectAssets(ix, k, used, new Set());
  for (const r of ix.campaign.restrictions) {
    const uses = used.has(assetKey(r.asset));
    checked.push(
      `${r.label} r${r.revision} on ${assetKey(r.asset)} frames ${inclusiveLabel(r.span)}: ${uses ? (findings.some((f) => f.restrictionId === r.id) ? 'overlap found' : 'source used, no overlapping frames') : 'source not used'}`,
    );
  }
  checked.push(`${edit.placements.length} placements across ${new Set(edit.placements.map((p) => p.track.index)).size} tracks in ${k}`);
  const disabled = edit.placements.filter((p) => !p.enabled).length;
  if (disabled) checked.push(`${disabled} disabled placements excluded from rendering`);

  const findingsDigest = digestOf({
    v: violations.map((f) => [f.restrictionId, f.restrictionRevision, f.outputSpans, f.certainty]),
    r: reviews.map((r) => [r.issue.code, r.span]),
  });
  const verification = verifyRender(ix, d);
  const approvals = approvalState(ix, d, findingsDigest, opts.requiredApprovals ?? ['picture'], violations);

  let status: StatusCode;
  let headline: string;
  let nextAction: string;
  let nextOwner: Person | undefined;
  if (exactViolations.length && published) {
    status = 'takedown-required';
    headline = `Live since ${describeInstant(parseInstant(d.publishAt), d.zone).local}: ${affectedFrames} restricted frame${affectedFrames === 1 ? '' : 's'} at output ${affectedSpans.map(inclusiveLabel).join(', ')}`;
    for (const f of exactViolations) {
      const r = ix.campaign.restrictions.find((x) => x.id === f.restrictionId)!;
      reasons.push(
        `The published file shows ${assetKey(r.asset)} frames ${f.sourceFrames.map(inclusiveLabel).join(', ') || inclusiveLabel(r.span)} at output ${f.outputSpans.map(inclusiveLabel).join(', ')} via ${pathSummary(f.path)}; as of ${evaluatedAt}: ${f.policy.reasons.join('; ')}`,
      );
    }
    nextAction = `Take down or replace the published file on ${d.outlet}`;
    nextOwner = d.owner ?? d.editor;
  } else if (exactViolations.length) {
    status = 'hold';
    const first = affectedSpans[0]!;
    headline = `${affectedFrames} restricted frame${affectedFrames === 1 ? '' : 's'} at output ${affectedSpans.map(inclusiveLabel).join(', ')}`;
    for (const f of exactViolations) {
      const r = ix.campaign.restrictions.find((x) => x.id === f.restrictionId)!;
      reasons.push(
        `${pathSummary(f.path)} shows ${assetKey(r.asset)} frames ${f.sourceFrames.map(inclusiveLabel).join(', ') || inclusiveLabel(r.span)} at output ${f.outputSpans.map(inclusiveLabel).join(', ')}; ${f.policy.reasons.join('; ')}`,
      );
    }
    nextAction = `Repair output frames from ${first.start}`;
    nextOwner = d.editor ?? d.owner;
  } else if (uncertainViolations.length || reviews.length) {
    status = 'review-required';
    headline = (published ? 'Published: ' : '') + (uncertainViolations.length
      ? `Possible exposure at output ${union(uncertainViolations.flatMap((f) => f.outputSpans)).map(inclusiveLabel).join(', ')}`
      : `${reviews.length} unresolved reference${reviews.length === 1 ? '' : 's'}`);
    for (const f of uncertainViolations) reasons.push(`${f.certainty} exposure via ${pathSummary(f.path)}: ${f.notes.join('; ') || 'certainty not exact'}`);
    for (const r of reviews) reasons.push(`${r.issue.message} (output ${inclusiveLabel(r.span)})`);
    nextAction = 'Confirm media identity or inspect the flagged frames';
    nextOwner = d.editor ?? d.owner;
  } else if (published) {
    // Already public: export verification and approval are history, not release gates.
    status = 'published';
    headline = atRelease.length ? 'Published inside a restriction window that has since ended' : 'Published; no restriction applies to it now';
    for (const f of atRelease) reasons.push(`At release (${d.publishAt}) output ${f.outputSpans.map(inclusiveLabel).join(', ')} was restricted: ${f.policy.reasons.join('; ')}. Record the breach; no takedown is needed now.`);
    for (const f of outsidePolicy) reasons.push(`As of ${evaluatedAt}: ${f.policy.reasons.join('; ')}`);
    nextAction = 'None; keep watching for new restrictions';
  } else if (!verification.ok) {
    status = 'replacement-awaiting-verification';
    headline = verification.label;
    reasons.push(verification.message);
    nextAction = verification.state === 'stale' ? 'Attach the export rendered from the current timeline' : 'Attach and verify the rendered file';
    nextOwner = d.editor ?? d.owner;
  } else if (approvals.missing.length) {
    status = 'awaiting-approval';
    headline = `Needs ${approvals.missing.join(', ')} approval`;
    for (const e of approvals.expired) reasons.push(`Approval by ${e.approval.reviewer.name} expired: ${e.reasons.join('; ')}`);
    if (!approvals.expired.length) reasons.push(`No current ${approvals.missing.join(', ')} approval for this revision`);
    nextAction = 'Review the verified render and approve';
    nextOwner = d.owner;
  } else {
    const anyRestrictionUsed = ix.campaign.restrictions.some((r) => used.has(assetKey(r.asset)));
    status = anyRestrictionUsed || outsidePolicy.length ? 'ready-under-checked-rules' : 'no-matching-restriction';
    headline = outsidePolicy.length
      ? `Uses restricted frames at ${union(outsidePolicy.flatMap((f) => f.outputSpans)).map(inclusiveLabel).join(', ')}, outside the active window`
      : anyRestrictionUsed
        ? 'Restricted source used, no restricted frames reach the output'
        : 'No restriction covers any source in this cut';
    for (const f of outsidePolicy) reasons.push(`Outside policy: ${f.policy.reasons.join('; ')}`);
    reasons.push(`${verification.label}; approved by ${approvals.valid.map((a) => a.reviewer.name).join(', ')}`);
    nextAction = 'None under checked rules';
  }
  if (exactViolations.length && reviews.length) for (const r of reviews) reasons.push(`Also needs review: ${r.issue.message}`);
  if (status === 'hold' && !verification.ok) reasons.push(`Render: ${verification.label}`);
  if (published && status !== 'takedown-required' && status !== 'published') reasons.push(`Already public since ${d.publishAt} (as of ${evaluatedAt}).`);
  return {
    delivery: d,
    editKey: k,
    status,
    label: STATUS_LABEL[status],
    headline,
    reasons,
    checked,
    violations,
    outsidePolicy,
    reviews,
    affectedSpans,
    affectedFrames,
    verification,
    approvals,
    findingsDigest,
    ...(nextOwner ? { nextOwner } : {}),
    nextAction,
    published,
    evaluatedAt,
  };
}

function collectAssets(ix: CampaignIndex, k: string, out: Set<string>, seen: Set<string>): void {
  if (seen.has(k)) return;
  seen.add(k);
  const e = ix.edit(k);
  if (!e) return;
  for (const p of e.placements) {
    const r = ix.resolve(p.child);
    if (r.kind === 'asset') out.add(assetKey(r.asset));
    else if (r.kind === 'edit') collectAssets(ix, editKey(r.edit), out, seen);
  }
}

export function pathSummary(path: readonly PathStep[]): string {
  return path
    .map((s) => `${s.editKey.split('@')[0]}${s.viaArtifact ? ` (render ${s.viaArtifact.artifactId})` : ''} ${s.track}:${s.label}`)
    .join(' → ');
}

/**
 * An approval stays valid only while the reviewed subject is unchanged: same timeline revision,
 * same picture, same render, same schedule and the same findings. Each mismatch is reported.
 */
export function approvalState(ix: CampaignIndex, d: Delivery, findingsDigest: string, required: readonly ApprovalScope[], violations: readonly Finding[]): ApprovalState {
  const k = editKey(d.edit);
  const e = ix.edit(k);
  const pic = e ? pictureDigest(e) : '';
  const valid: Approval[] = [];
  const expired: { approval: Approval; reasons: string[] }[] = [];
  for (const a of ix.campaign.approvals.filter((x) => x.deliveryId === d.id)) {
    const why: string[] = [];
    if (a.decision !== 'approved') why.push('decision was rejected');
    if (a.subject.editKey !== k) why.push(`approved ${a.subject.editKey}, delivery now uses ${k}`);
    else if (a.subject.pictureDigest !== pic) why.push('picture changed since review');
    if (a.subject.artifactSha256 && a.subject.artifactSha256 !== d.render?.artifactSha256) why.push('a different render is attached');
    if (a.subject.publishAt && a.subject.publishAt !== d.publishAt) why.push(`schedule changed from ${a.subject.publishAt} to ${d.publishAt}`);
    if (a.subject.findingsDigest !== undefined && a.subject.findingsDigest !== findingsDigest) {
      why.push(
        violations.length
          ? `restriction findings changed: now ${violations.map((v) => `${v.restrictionId} r${v.restrictionRevision} at ${v.outputSpans.map(spanKey).join(' ')}`).join(', ')}`
          : 'restriction findings changed since review',
      );
    }
    if (why.length) expired.push({ approval: a, reasons: why });
    else valid.push(a);
  }
  const missing = required.filter((s) => !valid.some((a) => a.scope === s || a.scope === 'release'));
  return { required, valid, expired, missing };
}
