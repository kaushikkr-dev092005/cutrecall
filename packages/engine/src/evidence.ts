import type { CampaignAnalysis } from './analysis.ts';
import type { RepairPlan } from './repair.ts';
import type { AuditEvent, GraphDelta } from './coordination.ts';
import { assetKey, editKey, type Campaign } from './model.ts';
import { inclusiveLabel } from './interval.ts';
import { digestOf } from './hash.ts';
import { describeInstant, parseInstant } from './time.ts';
import { pathSummary } from './analysis.ts';

export const ENGINE_VERSION = 'cutrecall-engine/0.1.0';

const finite = (n: number): number | null => (Number.isFinite(n) ? n : null);

export interface EvidenceExtras {
  readonly simulation?: boolean;
  readonly savedRevision?: number;
  readonly generatedAt: string;
  readonly jiraKeys?: Readonly<Record<string, string>>;
  readonly graph?: { readonly at: string; readonly query: string; readonly delta: GraphDelta; readonly source: string };
  readonly audit?: readonly AuditEvent[];
  readonly integrations?: Readonly<Record<string, 'verified' | 'unverified' | 'disconnected' | 'failed'>>;
}

export interface EvidenceReport {
  readonly schema: 'cutrecall.evidence/1';
  readonly software: string;
  readonly generatedAt: string;
  readonly synthetic: boolean;
  readonly simulation: boolean;
  readonly savedRevision?: number;
  readonly complete: boolean;
  readonly incompleteBecause: readonly string[];
  readonly campaign: { readonly id: string; readonly label: string; readonly digest: string };
  readonly restrictions: readonly unknown[];
  readonly deliveries: readonly unknown[];
  readonly lineageIssues: readonly unknown[];
  readonly repair?: unknown;
  readonly graph?: unknown;
  readonly audit?: readonly AuditEvent[];
  readonly integrations?: unknown;
  readonly disclaimer: string;
  readonly reportDigest: string;
}

export function buildEvidence(c: Campaign, a: CampaignAnalysis, plan: RepairPlan | undefined, x: EvidenceExtras): { json: EvidenceReport; markdown: string } {
  const incomplete: string[] = [];
  for (const d of a.deliveries) {
    if (d.status === 'hold' || d.status === 'takedown-required' || d.status === 'review-required' || d.status === 'awaiting-approval') incomplete.push(`${d.delivery.id}: ${d.headline}`);
    if (!d.verification.ok && !d.published) incomplete.push(`${d.delivery.id}: ${d.verification.label}`);
  }
  for (const [k, v] of Object.entries(x.integrations ?? {})) if (v !== 'verified') incomplete.push(`integration ${k}: ${v}`);
  const deliveries = a.deliveries.map((d) => ({
    id: d.delivery.id,
    label: d.delivery.label,
    timeline: d.editKey,
    timelineDigest: a.index.edit(d.editKey) ? a.index.digest(a.index.edit(d.editKey)!) : null,
    publishAt: d.delivery.publishAt,
    published: d.published,
    evaluatedAt: d.evaluatedAt,
    publishAtDisplay: describeInstant(parseInstant(d.delivery.publishAt), d.delivery.zone),
    region: d.delivery.region,
    outlet: d.delivery.outlet,
    jira: x.jiraKeys?.[d.delivery.id] ?? d.delivery.jira?.key ?? null,
    status: d.status,
    label_: d.label,
    headline: d.headline,
    reasons: d.reasons,
    checked: d.checked,
    affectedOutput: d.affectedSpans,
    violations: d.violations.map((f) => ({ restriction: `${f.restrictionId} r${f.restrictionRevision}`, path: pathSummary(f.path), output: f.outputSpans, source: f.sourceFrames, certainty: f.certainty, policy: f.policy.reasons })),
    outsidePolicy: d.outsidePolicy.map((f) => ({ restriction: `${f.restrictionId} r${f.restrictionRevision}`, output: f.outputSpans, policy: f.policy.reasons })),
    reviews: d.reviews.map((r) => ({ code: r.issue.code, message: r.issue.message, output: r.span })),
    render: { framesCompared: d.verification.framesCompared ?? null, state: d.verification.state, label: d.verification.label, message: d.verification.message, evidence: d.verification.evidence, sha256: d.delivery.render?.artifactSha256 ?? null },
    approvals: { valid: d.approvals.valid.map((v) => ({ by: v.reviewer.name, scope: v.scope, at: v.at })), expired: d.approvals.expired.map((e) => ({ by: e.approval.reviewer.name, reasons: e.reasons })), missing: d.approvals.missing },
  }));
  const repair = plan && {
    mode: plan.mode,
    method: plan.solve.method,
    status: plan.solve.status,
    objective: 'sum(edit cost) + reExport weight × distinct re-exports + review weight × distinct reviews',
    costModel: plan.costModel,
    limits: plan.solve.limits,
    nodes: plan.solve.nodes,
    // An infeasible or unfinished search has no finite cost. JSON cannot carry Infinity, so the report says null.
    cost: finite(plan.solve.cost),
    lowerBound: finite(plan.solve.lowerBound),
    uncovered: plan.solve.uncovered,
    chosen: plan.chosen.map((k) => ({ id: k.id, label: k.label, editCost: k.editCost, reExports: k.reExports, sideEffects: k.sideEffects })),
    runnerUp: plan.runnerUp ? { cost: finite(plan.runnerUp.cost), why: plan.runnerUp.why } : null,
    candidates: plan.candidates.length,
    sandbox: plan.after ? { remainingHolds: plan.after.holds, newViolations: plan.after.newViolations, residual: plan.after.residual } : null,
    note: 'Cost units are relative editorial effort from the configured model. They do not represent money or measured time.',
  };
  const body = {
    schema: 'cutrecall.evidence/1' as const,
    software: ENGINE_VERSION,
    generatedAt: x.generatedAt,
    synthetic: c.synthetic,
    simulation: x.simulation ?? false,
    ...(x.savedRevision !== undefined ? { savedRevision: x.savedRevision } : {}),
    complete: incomplete.length === 0,
    incompleteBecause: incomplete,
    campaign: { id: c.id, label: c.label, digest: a.campaignDigest },
    restrictions: c.restrictions.map((r) => ({ id: r.id, revision: r.revision, source: assetKey(r.asset), sourceSha256: a.index.assets.get(assetKey(r.asset))?.sha256 ?? null, frames: r.span, inclusive: inclusiveLabel(r.span), before: r.before ?? null, reason: r.reason, authority: r.authority, evidence: r.evidence ?? null, confirmedBy: r.confirmedBy ?? null })),
    deliveries,
    lineageIssues: a.lineageIssues,
    ...(repair ? { repair } : {}),
    ...(x.graph ? { graph: x.graph } : {}),
    ...(x.audit ? { audit: x.audit } : {}),
    ...(x.integrations ? { integrations: x.integrations } : {}),
    disclaimer: 'This report records an internal production decision under the checked rules. It does not certify legal clearance. Hashes support integrity checks and are not digital signatures.',
  };
  const json: EvidenceReport = { ...body, reportDigest: digestOf(body) };
  return { json, markdown: toMarkdown(c, json, a) };
}

function toMarkdown(c: Campaign, r: EvidenceReport, a: CampaignAnalysis): string {
  const L: string[] = [];
  L.push(`# CutRecall release evidence: ${c.label}`);
  if (c.asOf) L.push('', `> Publication clock simulation as of ${c.asOf}. Publication and removal are advisory only.`);
  if (r.simulation) L.push('', '> **Unsaved simulation.** This report reflects proposed changes to the saved campaign.');
  if (r.savedRevision !== undefined) L.push('', `Saved revision ${r.savedRevision}.`);
  if (!r.complete) L.push('', `> **INCOMPLETE.** ${r.incompleteBecause.join('; ')}`);
  if (c.synthetic) L.push('', '> Sample data. Media, people and policy are fictional.');
  L.push('', `Generated ${r.generatedAt} by ${r.software}. Campaign digest \`${r.campaign.digest.slice(0, 16)}\`. Report digest \`${r.reportDigest.slice(0, 16)}\`.`);
  L.push('', '## Restrictions');
  for (const x of c.restrictions) L.push(`- **${x.label}** (${x.id} r${x.revision}): ${assetKey(x.asset)} frames ${inclusiveLabel(x.span)} before ${x.before ?? 'always'}. ${x.reason} Authority: ${x.authority}.`);
  L.push('', '## Deliveries', '', '| Delivery | Timeline | Publish | Status | Output frames | Render | Approval |', '|---|---|---|---|---|---|---|');
  for (const d of a.deliveries)
    L.push(`| ${d.delivery.label} | ${d.editKey} | ${describeInstant(parseInstant(d.delivery.publishAt), d.delivery.zone).local} | ${d.label} | ${d.affectedSpans.map(inclusiveLabel).join(', ') || '—'} | ${d.verification.label} | ${d.approvals.valid.length ? 'current' : d.approvals.expired.length ? 'expired' : 'none'} |`);
  for (const d of a.deliveries) {
    L.push('', `### ${d.delivery.label}: ${d.label}`, '', d.headline);
    for (const v of d.violations) L.push(`- Source frames ${v.sourceFrames.map(inclusiveLabel).join(', ')} → output ${v.outputSpans.map(inclusiveLabel).join(', ')} (${v.certainty}). ${pathSummary(v.path)}`);
    if (d.delivery.render) L.push(`- Render SHA-256 \`${d.delivery.render.artifactSha256}\``, `- Render check: ${d.verification.label}. ${d.verification.message}`);
    if (d.delivery.jira) L.push(`- Jira ${d.delivery.jira.key}${d.delivery.jira.removed ? ' (link removed)' : ''}`);
    for (const x of d.reasons) L.push(`- ${x}`);
    L.push('', 'Checked:');
    for (const x of d.checked) L.push(`- ${x}`);
  }
  const rep = r.repair as { status: string; method: string; cost: number | null; chosen: { label: string; editCost: number }[]; runnerUp: { why: string } | null; note: string } | undefined;
  if (rep) {
    L.push('', '## Repair plan', '', rep.cost === null ? `${rep.status} by ${rep.method}. No plan covers every hold, so there is no cost.` : `${rep.status} by ${rep.method}, cost ${rep.cost}.`);
    for (const x of rep.chosen) L.push(`- ${x.label} (cost ${x.editCost})`);
    if (rep.runnerUp) L.push('', `Runner-up: ${rep.runnerUp.why}`);
    L.push('', rep.note);
  }
  if (a.lineageIssues.length) {
    L.push('', '## Lineage issues');
    for (const i of a.lineageIssues) L.push(`- ${i.code}: ${i.message}`);
  }
  L.push('', '---', r.disclaimer);
  return L.join('\n');
}

export const editKeyOf = editKey;
