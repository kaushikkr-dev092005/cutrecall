/**
 * Rovo actions. They call the same engine as the UI on the stored campaign revision and return facts
 * with their provenance. The only write is a draft restriction, which changes nothing until the producer
 * confirms it in CutRecall.
 */
import { analyzeCampaign, planRepairs, inclusiveLabel, pathSummary, describeInstant, parseInstant, assetKey, type Campaign } from '../packages/engine/src/index.ts';

const tag = (c: Campaign, revision: number) => ({ campaign: c.label, campaignRevision: revision, sampleData: c.synthetic, computedBy: 'CutRecall engine on the saved revision (not simulated)' });

function findDelivery(c: Campaign, q: string | undefined) {
  if (!q) return undefined;
  const s = q.trim().toLowerCase();
  return c.deliveries.find((d) => d.id.toLowerCase() === s || d.label.toLowerCase() === s) ?? c.deliveries.find((d) => d.label.toLowerCase().includes(s) || s.includes(d.id.toLowerCase()));
}

export function traceExposure(c: Campaign, revision: number, restrictionId?: string) {
  const a = analyzeCampaign(c);
  const rows = a.deliveries.flatMap((d) =>
    [...d.violations, ...d.outsidePolicy]
      .filter((f) => !restrictionId || f.restrictionId === restrictionId)
      .map((f) => {
        const r = c.restrictions.find((x) => x.id === f.restrictionId)!;
        return {
          delivery: d.delivery.label,
          jira: d.delivery.jira?.key ?? null,
          status: d.label,
          blocked: f.policy.applies,
          source: `${assetKey(r.asset)} frames ${f.sourceFrames.map(inclusiveLabel).join(', ')}`,
          outputFrames: f.outputSpans.map(inclusiveLabel).join(', '),
          path: pathSummary(f.path),
          certainty: f.certainty,
          rule: `${r.label} (${r.id} r${r.revision}): ${r.reason}`,
          scheduled: describeInstant(parseInstant(d.delivery.publishAt), d.delivery.zone),
          why: f.policy.reasons.join('; '),
        };
      }),
  );
  return { ...tag(c, revision), restrictions: c.restrictions.map((r) => ({ id: r.id, revision: r.revision, frames: inclusiveLabel(r.span), before: r.before })), exposures: rows, note: rows.length ? undefined : 'No delivery shows restricted frames under the current rules.' };
}

export function explainDelivery(c: Campaign, revision: number, q: string) {
  const d = findDelivery(c, q);
  if (!d) return { ...tag(c, revision), error: `No delivery matches "${q}". Known deliveries: ${c.deliveries.map((x) => `${x.id} (${x.label})`).join(', ')}. Ask the user which one they mean.` };
  const a = analyzeCampaign(c).deliveries.find((x) => x.delivery.id === d.id)!;
  return {
    ...tag(c, revision),
    delivery: d.label,
    id: d.id,
    timeline: a.editKey,
    jira: d.jira?.key ?? null,
    status: a.label,
    headline: a.headline,
    reasons: a.reasons,
    checked: a.checked,
    scheduled: describeInstant(parseInstant(d.publishAt), d.zone),
    render: `${a.verification.label}: ${a.verification.message}`,
    approvals: { current: a.approvals.valid.map((x) => x.reviewer.name), expired: a.approvals.expired.map((e) => `${e.approval.reviewer.name}: ${e.reasons.join('; ')}`) },
    nextOwner: a.nextOwner?.name ?? null,
    nextAction: a.nextAction,
  };
}

export function previewRepair(c: Campaign, revision: number, mode?: string) {
  const plan = planRepairs(c, { mode: mode === 'allow-rescheduling' ? 'allow-rescheduling' : 'preserve-launch' });
  return {
    ...tag(c, revision),
    simulated: true,
    note: 'This is a sandbox preview. Nothing was edited, exported or created.',
    mode: plan.mode,
    solver: `${plan.solve.method}, ${plan.solve.status}`,
    cost: plan.solve.cost,
    costMeaning: 'relative editorial effort units from the configured cost model, not money or time',
    actions: plan.chosen.map((x) => ({ action: x.label, cost: x.editCost, affects: x.deliveries, sideEffects: x.sideEffects })),
    reExports: plan.reExports,
    afterPlan: plan.after ? { remainingHolds: plan.after.holds, newViolations: plan.after.newViolations } : null,
    runnerUp: plan.runnerUp?.why ?? null,
  };
}

export function listPendingEvidence(c: Campaign, revision: number, q?: string) {
  const a = analyzeCampaign(c);
  const target = q ? findDelivery(c, q)?.id : undefined;
  const items = a.deliveries
    .filter((d) => !target || d.delivery.id === target)
    .flatMap((d) => [
      ...(d.verification.ok ? [] : [`${d.delivery.label}: render ${d.verification.label}. ${d.verification.message}`]),
      ...d.approvals.missing.map((s) => `${d.delivery.label}: needs ${s} approval${d.approvals.expired.length ? ` (expired: ${d.approvals.expired.map((e) => e.reasons.join('; ')).join(' | ')})` : ''}`),
      ...d.reviews.map((r) => `${d.delivery.label}: ${r.issue.message}`),
      ...(d.status === 'hold' ? [`${d.delivery.label}: hold at output ${d.affectedSpans.map(inclusiveLabel).join(', ')}; a repaired, verified export is required`] : []),
    ]);
  return { ...tag(c, revision), pending: items, lineageIssues: a.lineageIssues.map((i) => i.message), complete: items.length === 0 };
}

/** What the agent tells the user about a stored draft. */
export function describeDraft(c: Campaign, revision: number, s: { draft: import('../packages/engine/src/index.ts').RestrictionDraft; createdAt: string }) {
  const d = s.draft;
  const zone = c.zone;
  const when = (iso?: string) => (iso ? describeInstant(parseInstant(iso), zone).local : null);
  return {
    ...tag(c, revision),
    draftId: d.id,
    state: d.restriction ? 'ready for the producer to confirm' : 'needs answers before it can be confirmed',
    readFrom: d.source.issueKey ? `${d.source.issueKey}${d.source.commentId ? ` comment ${d.source.commentId}` : ''}${d.source.author ? ` by ${d.source.author}` : ''}` : 'text supplied in the conversation',
    instruction: d.source.text,
    proposed: {
      source: d.asset ? `${d.asset.label} (${d.asset.id}), matched "${d.asset.matched}"` : null,
      frames: d.span ? inclusiveLabel(d.span) : null,
      restrictedBefore: when(d.before),
      restrictedFrom: when(d.notBefore),
      revises: d.replaces ? `${d.replaces.id} r${d.replaces.revision}` : 'new restriction',
    },
    assumptions: d.assumptions,
    questions: d.questions,
    next: 'Open Apps → CutRecall → Release gate & intake → Embargo intake to review the change and confirm it. Nothing changes until the producer confirms and saves.',
  };
}