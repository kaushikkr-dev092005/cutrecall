/** Project a permission-filtered graph read onto the saved cut. No I/O, approvals or Jira writes. */
import { analyzeCampaign, type CampaignAnalysis, type DeliveryAnalysis } from './analysis.ts';
import type { GraphDelta } from './coordination.ts';
import { inclusiveLabel } from './interval.ts';
import { assetKey, type Campaign } from './model.ts';
import { linkDelivery, markLinkRemoved } from './ops.ts';
import { applyChanges, planRepairs, type RepairPlan } from './repair.ts';

export function projectLinks(c: Campaign, delta: GraphDelta, root: string): Campaign {
  let next = c;
  for (const { item, deliveryId } of [...delta.joined].sort((a, b) => a.item.key.localeCompare(b.item.key))) {
    const old = next.deliveries.find(d => d.id === deliveryId)?.jira;
    if (old?.key !== item.key || old.removed || old.source !== 'teamwork-graph') {
      next = linkDelivery(next, deliveryId, item.key, 'teamwork-graph');
    }
  }
  for (const { key } of delta.removed) {
    if (next.deliveries.some(d => d.jira?.key === key && !d.jira.removed)) next = markLinkRemoved(next, key);
  }
  return next === c ? c : { ...next, campaignIssueKey: root };
}

function usable(p: RepairPlan) {
  return ['optimal', 'best-found'].includes(p.solve.status) && !p.solve.uncovered.length && Number.isFinite(p.solve.cost);
}

function metrics(a: CampaignAnalysis, p: RepairPlan) {
  return {
    deliveries: a.deliveries.length, holds: a.counts.hold, takedowns: a.counts['takedown-required'],
    reviews: a.counts['review-required'], effort: usable(p) ? p.solve.cost : null,
    exports: usable(p) ? p.reExports.length : null, solver: p.solve.status,
  };
}

function describe(c: Campaign, d: DeliveryAnalysis) {
  return {
    id: d.delivery.id, label: d.delivery.label, edit: d.editKey, status: d.status, decision: d.label,
    output: d.affectedSpans.map(inclusiveLabel), affectedFrames: d.affectedFrames,
    scheduled: d.delivery.publishAt, productionOwner: d.nextOwner?.name ?? null, next: d.nextAction,
    render: d.verification.label, approvalsMissing: d.approvals.missing,
    evidence: d.violations.map(f => {
      const r = c.restrictions.find(x => x.id === f.restrictionId)!;
      return { source: assetKey(r.asset), frames: f.sourceFrames.map(inclusiveLabel),
        output: f.outputSpans.map(inclusiveLabel), certainty: f.certainty, rule: r.id, revision: r.revision,
        lift: r.before ?? null, why: f.policy.reasons };
    }),
  };
}

const blocked = (d: DeliveryAnalysis) => ['hold', 'takedown-required', 'review-required',
  'replacement-awaiting-verification', 'awaiting-approval'].includes(d.status);

/** Replay the original edit list on the expanded scope. Never infer a miss just from a cost difference. */
export function compareHandoff(saved: Campaign, projected: Campaign, joined: GraphDelta['joined']) {
  const base = analyzeCampaign(saved);
  const next = analyzeCampaign(projected);
  const oldPlan = planRepairs(saved, {}, base);
  const newPlan = base.campaignDigest === next.campaignDigest ? oldPlan : planRepairs(projected, {}, next);
  const replay = usable(oldPlan) ? analyzeCampaign(applyChanges(projected, oldPlan.chosen.flatMap(x => x.changes))) : null;
  const unsafe = (a: CampaignAnalysis) => a.deliveries.filter(d => d.violations.length > 0);
  const mapped = joined.map(({ item, deliveryId }) => {
    const d = next.deliveries.find(x => x.delivery.id === deliveryId)!;
    return { key: item.key, jiraStatus: item.status ?? null, category: item.statusCategory ?? null,
      doneButBlocked: item.statusCategory === 'done' && blocked(d),
      added: !saved.deliveries.some(x => x.id === deliveryId), ...describe(projected, d) };
  });
  return {
    sample: saved.synthetic, baselineDigest: base.campaignDigest, projectedDigest: next.campaignDigest,
    before: metrics(base, oldPlan), after: metrics(next, newPlan),
    oldPlanMisses: replay ? unsafe(replay).map(d => describe(replay.index.campaign, d)) : null,
    newPlanResidual: usable(newPlan) ? unsafe(newPlan.after?.analysis ?? next).map(d => d.delivery.id) : null,
    newPlanReviews: newPlan.after?.residual ?? next.deliveries.filter(d => d.status === 'review-required').map(d => d.delivery.id),
    mapped,
    repairs: newPlan.chosen.map(x => ({ label: x.label, deliveries: x.deliveries, effort: x.editCost })),
    addedExports: newPlan.reExports.filter(x => !oldPlan.reExports.includes(x)),
    planBasis: 'Fixed launch, saved effort weights. Units are relative editorial effort. Replays are simulations. Verify new exports and obtain human approval.',
  };
}
export type Handoff = ReturnType<typeof compareHandoff>;
