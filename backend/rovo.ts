/**
 * Rovo actions. They share the workbench engine. Check handoff also reads visible linked work again. Results come
 * with their provenance. The only write is a draft restriction, which changes nothing until the producer
 * confirms it in CutRecall.
 */
import type { recheckGraph } from './service.ts';
import { analyzeCampaign, planRepairs, inclusiveLabel, pathSummary, describeInstant, parseInstant, assetKey, type Campaign } from '../packages/engine/src/index.ts';

const tag = (c: Campaign, revision: number) => ({
  campaign: c.label, campaignRevision: revision, sampleData: c.synthetic, computedBy: 'Saved campaign only. For current linked work use Check handoff.',
  // Say so whenever these answers come from a "Simulate as of" clock rather than real time.
  ...(c.asOf ? {
    simulatedClock: c.asOf,
    clockNote: `This saved revision carries a simulated publication clock (as of ${c.asOf}). Statuses such as Published or Takedown required reflect that simulation, not real time. The release gate, the Release clearance field and proposed Jira work ignore the simulation. Tell the user before quoting any status.`,
  } : {}),
});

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

/** Small output for chat. Never return raw Jira text, cached invisible keys or platform identifiers. */
export function handoffAnswer(reference: string, { run, changed, checkedAt }: Awaited<ReturnType<typeof recheckGraph>>) {
  const h = run.comparison;
  const conflicts = h.mapped.filter(d => d.doneButBlocked);
  const missingStatus = h.mapped.filter(d => !d.category).length;
  const issuesToReview = run.delta.triage.length + run.delta.removed.length + missingStatus;
  const rows = [...h.mapped].sort((a, b) => Number(b.doneButBlocked) - Number(a.doneButBlocked) || Number(b.added) - Number(a.added));
  const limit = 6;
  const clipped = rows.length > limit || (h.oldPlanMisses?.length ?? 0) > limit || h.repairs.length > limit ||
    rows.some(r => r.evidence.length > 2);
  const partial = run.truncated || clipped || issuesToReview > 0 || !run.returnedKeys.length;
  const compact = <T extends HandoffRow>(row: T) => ({ ...row, evidence: row.evidence.slice(0, 2) });
  return {
    reference, comparedAt: checkedAt, rereadAt: run.at, root: run.campaignIssue, revision: run.revision,
    read: run.query, coverage: partial ? 'limited, review required' : 'visible linked work only',
    changedSinceWorkbench: changed, syntheticMedia: h.sample, graphPages: run.pages,
    graphIncomplete: run.truncated, unmapped: run.delta.triage.length, noLongerVisible: run.delta.removed.length,
    unknownStatus: missingStatus, abbreviated: clipped, visibleCount: run.returnedKeys.length,
    jiraDoneButBlocked: conflicts.length, mapped: rows.slice(0, limit).map(compact),
    original: h.before, withLinks: h.after,
    oldPlanMisses: h.oldPlanMisses?.slice(0, limit).map(compact) ?? null,
    proposedRepairs: h.repairs.slice(0, limit), remainingExposureCount: h.newPlanResidual?.length ?? null,
    remainingReviews: h.newPlanReviews.length, basis: h.planBasis,
    instruction: [
      changed ? 'Results changed. Tell the user to refresh the workbench first.' : 'Compare the saved plan and visible linked work.',
      partial ? 'Coverage is limited. Do not infer safety or link deletion from absence.' : '',
      'Jira completion is workflow status only. Production owners come from the campaign. Cite exact frames, revision and Jira keys. Never authorize publication.',
    ].filter(Boolean).join(' '),
  };
}
type HandoffRow = import('../packages/engine/src/index.ts').Handoff['mapped'][number] |
  NonNullable<import('../packages/engine/src/index.ts').Handoff['oldPlanMisses']>[number];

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
