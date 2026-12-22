/** Forge function entry points. Bundled by esbuild into src/index.js before `forge deploy`. */
import Resolver from '@forge/resolver';
import { forgeGraph, forgeJira, forgeKv } from './forge.ts';
import * as svc from './service.ts';
import * as rovo from './rovo.ts';
import * as policy from './policy.ts';
import { forgeConfluence } from './confluence.ts';
import { ConflictError, GraphUnavailableError, UserError, type Ctx } from './ports.ts';
import * as input from './input.ts';

const deps: svc.Deps = { kv: forgeKv, jira: forgeJira, graph: forgeGraph, confluence: forgeConfluence };

interface ForgeContext {
  accountId?: string;
  principal?: { accountId?: string };
  cloudId?: string;
  installContext?: string;
  extension?: { issue?: { key?: string; id?: string } };
}

function ctxOf(c: ForgeContext): Ctx {
  if (!c.accountId) throw new UserError('No signed-in user');
  return {
    accountId: c.accountId,
    cloudId: c.cloudId ?? '',
    installation: c.installContext ?? c.cloudId ?? 'unknown',
    now: () => new Date().toISOString(),
    correlationId: input.correlationId(),
  };
}

type Out<T> = { ok: true; data: T } | { ok: false; error: string; code: 'conflict' | 'user' | 'permission' | 'unavailable' | 'internal' };

async function wrap<T>(f: () => Promise<T>): Promise<Out<T>> {
  try {
    return { ok: true, data: await f() };
  } catch (e) {
    const err = e as Error & { status?: number };
    if (e instanceof ConflictError) return { ok: false, error: err.message, code: 'conflict' };
    if (e instanceof UserError) return { ok: false, error: err.message, code: 'user' };
    if (e instanceof GraphUnavailableError) return { ok: false, error: `${err.message}. No current graph result. Previous records were left unchanged.`, code: 'unavailable' };
    // Platform and internal error text can carry response bodies or implementation detail: log it, show a reference.
    const reference = input.correlationId();
    console.error('cutrecall resolver error', reference, err.status ?? '', err.message);
    if (err.status === 401 || err.status === 403) return { ok: false, error: `Jira refused this request for your account (HTTP ${err.status}). Check your permissions and try again. Reference ${reference}.`, code: 'permission' };
    return { ok: false, error: `CutRecall could not complete this request. Nothing was changed by this step unless shown otherwise. Reference ${reference}.`, code: 'internal' };
  }
}

const resolver = new Resolver();

resolver.define('platformCheck', async ({ context }) =>
  wrap(async () => {
    const c = context as ForgeContext;
    const checks: Record<string, { status: 'verified' | 'failed'; detail: string }> = {};
    try {
      const probe = new Date().toISOString();
      await forgeKv.set('probe:last', probe);
      if (await forgeKv.get('probe:last') !== probe) throw new Error('Storage read did not match the check value. Retry the check.');
      checks['storage'] = { status: 'verified', detail: 'Forge KVS write and read' };
    } catch (e) {
      checks['storage'] = { status: 'failed', detail: (e as Error).message };
    }
    try {
      const me = await forgeJira.myself();
      checks['jira'] = { status: 'verified', detail: `Jira REST /myself as ${me.displayName}` };
    } catch (e) {
      checks['jira'] = { status: 'failed', detail: (e as Error).message };
    }
    try {
      const r = await forgeGraph.echo();
      checks['teamworkGraph'] = { status: r.ok ? 'verified' : 'failed', detail: r.ok ? 'Teamwork Graph echo answered' : JSON.stringify(r.raw).slice(0, 300) };
    } catch (e) {
      checks['teamworkGraph'] = { status: 'failed', detail: (e as Error).message };
    }
    return { at: new Date().toISOString(), cloudId: c.cloudId ?? null, checks };
  }),
);

resolver.define('getState', async ({ payload, context }) =>
  wrap(() => svc.openCampaign(deps, ctxOf(context as ForgeContext), (payload as { openId?: string })?.openId)),
);

resolver.define('saveCampaign', async ({ payload, context }) =>
  wrap(async () => {
    const p = payload as { campaign: unknown; expectedRevision: number | null; action?: string; graphReview?: svc.GraphReview };
    const ctx = ctxOf(context as ForgeContext);
    const saved = await svc.saveReviewedCampaign(deps, ctx, p.campaign, p.expectedRevision ?? null, String(p.action ?? 'save').slice(0, 80), p.graphReview);
    // Keep the Release clearance field in step with the saved revision. Best effort: the save already committed.
    let clearance: svc.ClearanceSync | { error: string };
    try {
      clearance = await svc.syncClearance(deps, ctx, { campaignId: (p.campaign as { id: string }).id, ...saved });
    } catch (e) {
      clearance = { error: (e as Error).message };
    }
    return { ...saved, clearance };
  }),
);

resolver.define('draftFromMessage', async ({ payload, context }) =>
  wrap(async () => {
    const p = payload as svc.SavedTarget & { issueKey?: string; text?: string };
    return svc.draftFromMessage(deps, ctxOf(context as ForgeContext), { campaignId: p.campaignId, expectedRevision: p.expectedRevision, digest: p.digest, ...(p.issueKey ? { issueKey: String(p.issueKey) } : {}), ...(p.text ? { text: String(p.text) } : {}), via: 'workbench' });
  }),
);

resolver.define('listDrafts', async ({ payload, context }) =>
  wrap(() => svc.listDrafts(deps, ctxOf(context as ForgeContext), payload as unknown as svc.SavedTarget)));

resolver.define('setDraftState', async ({ payload, context }) =>
  wrap(async () => {
    const p = payload as svc.SavedTarget & { id?: string; state?: string };
    if (p.state !== 'applied' && p.state !== 'dismissed') throw new UserError('state must be applied or dismissed');
    return svc.setDraftState(deps, ctxOf(context as ForgeContext), p, String(p.id ?? ''), p.state);
  }),
);

// R04: policy passages bound to Confluence page versions. Proposes evidence; never changes the campaign.
resolver.define('bindPolicySource', async ({ payload, context }) => wrap(() => {
  const p = payload as svc.SavedTarget & { restrictionId?: string; pageId?: string; passage?: string };
  return policy.bindPolicySource(deps, ctxOf(context as ForgeContext), p, { restrictionId: String(p.restrictionId ?? ''), pageId: String(p.pageId ?? ''), passage: String(p.passage ?? '').slice(0, 4000) });
}));

resolver.define('checkPolicySources', async ({ payload, context }) =>
  wrap(() => policy.checkPolicySources(deps, ctxOf(context as ForgeContext), payload as unknown as svc.SavedTarget)));

resolver.define('syncClearance', async ({ payload, context }) => wrap(() => {
  const p = payload as { campaignId: string; revision: number; digest: string };
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(p.campaignId)) throw new UserError('Invalid campaign.');
  return svc.syncClearance(deps, ctxOf(context as ForgeContext), p);
}));

resolver.define('listProjects', async () => wrap(() => forgeJira.projects()));

resolver.define('previewIncident', async ({ payload, context }) =>
  wrap(async () => {
    const ctx = ctxOf(context as ForgeContext);
    return svc.previewIncident(deps, ctx, input.savedTarget(payload), input.planOptions((payload as { planOptions?: unknown } | undefined)?.planOptions));
  }),
);

resolver.define('commitIncident', async ({ payload, context }) =>
  wrap(async () => {
    const ctx = ctxOf(context as ForgeContext);
    return svc.commitIncident(deps, ctx, input.commitRequest(payload));
  }),
);

resolver.define('refreshGraph', async ({ payload, context }) =>
  wrap(async () => {
    const ctx = ctxOf(context as ForgeContext);
    const key = input.issueKey((payload as { issueKey?: unknown } | undefined)?.issueKey);
    const p = input.savedTarget(payload);
    if (!p.digest) throw new UserError('Reload the campaign before reading linked work.');
    return svc.refreshGraph(deps, ctx, key, { campaignId: p.campaignId, revision: p.expectedRevision, digest: p.digest });
  }),
);

resolver.define('confirmGraphPreview', async ({ payload, context }) => wrap(async () => {
  const reference = String((payload as { reference?: string }).reference ?? '');
  const check = await svc.recheckGraph(deps, ctxOf(context as ForgeContext), reference);
  if (check.changed || check.run.truncated) throw new ConflictError('Linked work changed or is incomplete. Read linked work again before previewing.');
  return { digest: check.run.comparison.projectedDigest };
}));

type MappingRequest = svc.SavedTarget & { issueKey: string; deliveryId: string; previous?: string | null };
resolver.define('reviewMapping', async ({ payload, context }) =>
  wrap(() => svc.reviewMapping(deps, ctxOf(context as ForgeContext), payload as unknown as MappingRequest)));

resolver.define('setMapping', async ({ payload, context }) =>
  wrap(async () => {
    const p = payload as unknown as MappingRequest;
    const ctx = ctxOf(context as ForgeContext);
    await svc.reviewMapping(deps, ctx, p);
    await svc.setMapping(deps, p.campaignId, { issueKey: p.issueKey, deliveryId: p.deliveryId, source: 'manual' }, p.previous, ctx);
    return { issueKey: p.issueKey, deliveryId: p.deliveryId };
  }),
);

resolver.define('retireMapping', async ({ payload, context }) =>
  wrap(async () => {
    const ctx = ctxOf(context as ForgeContext);
    const p = (payload ?? {}) as { issueKey?: unknown; previous?: unknown };
    if (p.previous !== null && typeof p.previous !== 'string') throw new UserError('Review the mapping before retiring it.');
    const left = await svc.retireMapping(deps, ctx, { ...input.savedTarget(payload), issueKey: input.issueKey(p.issueKey), previous: p.previous });
    return { issueKey: input.issueKey(p.issueKey), remaining: left.length };
  }),
);

resolver.define('assignable', async ({ payload, context }) =>
  wrap(async () => {
    ctxOf(context as ForgeContext);
    const p = (payload ?? {}) as { projectKey?: unknown; query?: unknown };
    return forgeJira.assignable(input.projectKey(p.projectKey), input.text(p.query, 100) ?? '');
  }),
);

resolver.define('evidence', async ({ payload, context }) => wrap(() => {
  const ctx = ctxOf(context as ForgeContext);
  const p = (payload ?? {}) as { planOptions?: unknown; simulation?: unknown };
  return svc.evidence(deps, ctx, input.savedTarget(payload), input.planOptions(p.planOptions), p.simulation);
}));

resolver.define('auditTrail', async ({ payload, context }) =>
  wrap(() => svc.visibleAudit(deps, ctxOf(context as ForgeContext), payload as unknown as svc.SavedTarget)));

resolver.define('issueContext', async ({ context }) =>
  wrap(async () => {
    const key = (context as ForgeContext).extension?.issue?.key;
    if (!key) throw new UserError('No work item in context');
    return { issueKey: key, ...(await svc.issueContext(deps, key, ctxOf(context as ForgeContext))) };
  }),
);

export const handler = resolver.getDefinitions();
export { handler as resolver };

// Saved-only tools have a different contract from the reference-only live recheck.
type SavedAction = { campaignId?: string; expectedRevision?: string | number };
async function withCampaign<T>(input: SavedAction, context: ForgeContext | undefined,
  f: (s: Awaited<ReturnType<typeof svc.requireCampaign>>, ctx: Ctx, target: svc.SavedTarget) => T) {
  try {
    const accountId = context?.principal?.accountId ?? context?.accountId ?? (await forgeJira.myself()).accountId;
    if (!accountId) return { error: 'No signed-in user; drafts must be attributable.' };
    const ctx = ctxOf({ ...context, accountId });
    const target = { campaignId: String(input?.campaignId ?? ''), expectedRevision: Number(input?.expectedRevision) };
    const s = await svc.requireCampaign(deps, ctx, target);
    return await f(s, ctx, { ...target, digest: s.digest });
  } catch (e) {
    return { error: e instanceof UserError || e instanceof ConflictError ? e.message : 'Could not read this campaign as you. Check access in CutRecall.' };
  }
}

export const rovoTraceExposure = async (p: SavedAction & { restrictionId?: string }, ctx?: ForgeContext) =>
  withCampaign(p, ctx, s => rovo.traceExposure(s.campaign, s.revision, p.restrictionId || undefined));
export const rovoExplainDelivery = async (p: SavedAction & { delivery?: string }, ctx?: ForgeContext) =>
  withCampaign(p, ctx, s => rovo.explainDelivery(s.campaign, s.revision, String(p.delivery ?? '')));
export const rovoPreviewRepair = async (p: SavedAction & { mode?: string }, ctx?: ForgeContext) =>
  withCampaign(p, ctx, s => rovo.previewRepair(s.campaign, s.revision, p.mode));
export const rovoListPendingEvidence = async (p: SavedAction & { delivery?: string }, ctx?: ForgeContext) =>
  withCampaign(p, ctx, s => rovo.listPendingEvidence(s.campaign, s.revision, p.delivery || undefined));

export const rovoDraftRestriction = async (p: SavedAction & { issueKey?: string; text?: string; context?: ForgeContext & { jira?: { issueKey?: string | number } } }, context?: ForgeContext) =>
  withCampaign(p, context, async (s, ctx, target) => {
    const key = typeof p.issueKey === 'string' ? p.issueKey.trim().toUpperCase() : '';
    const issueKey = input.ISSUE_KEY.test(key) ? key : p.context?.jira?.issueKey;
    const text = input.text(p.text, 2000);
    const stored = await svc.draftFromMessage(deps, ctx, { ...target,
      ...(issueKey && !text ? { issueKey: String(issueKey) } : {}), ...(text ? { text } : {}), via: 'rovo' });
    return rovo.describeDraft(s.campaign, s.revision, stored);
  });

/** Rovo passes user identity separately from model-supplied action inputs. */
export const rovoCheckHandoff = async (payload: { reference?: string }, context: ForgeContext = {}) => {
  try {
    const accountId = context.principal?.accountId ?? context.accountId ?? (await forgeJira.myself()).accountId;
    const reference = String(payload?.reference ?? '').trim().toUpperCase();
    const result = await svc.recheckGraph(deps, ctxOf({ ...context, accountId }), reference);
    return rovo.handoffAnswer(reference, result);
  } catch (e) {
    // Raw platform errors and cached results must never become an answer.
    const reason = e instanceof UserError || e instanceof ConflictError
      ? e.message : 'Could not recheck Jira and Teamwork Graph as you. Verify permissions and refresh in CutRecall.';
    return { verified: false, state: 'unknown', reason, instruction: 'Do not report a release decision or reuse earlier results.' };
  }
};

interface ValidatorArgs {
  issue?: { id?: string; key?: string };
  user?: { accountId?: string };
  context?: { cloudId?: string };
}

/**
 * jira:workflowValidator. Refuses the transition while a linked delivery is on Hold, needs a takedown
 * or review, has a stale or missing export, or awaits approval. Fails closed if the check cannot run.
 */
export const releaseGateValidator = async (args: ValidatorArgs) => {
  const key = args?.issue?.key;
  if (!key) return { result: false, errorMessage: 'CutRecall could not identify this work item. Retry the transition with a valid issue key.' };
  const ctx: Ctx = {
    accountId: args.user?.accountId ?? 'unknown',
    cloudId: args.context?.cloudId ?? '',
    installation: args.context?.cloudId ?? 'unknown',
    now: () => new Date().toISOString(),
    correlationId: input.correlationId(),
  };
  if (!input.ISSUE_KEY.test(key)) return { result: false, errorMessage: 'CutRecall could not identify this work item. Retry the transition with a valid issue key.' };
  try {
    const g = await svc.gateCheck(deps, ctx, key);
    return g.allow ? { result: true } : { result: false, errorMessage: g.message };
  } catch (e) {
    // A user-facing reason is safe to show; anything else is logged and referenced, never echoed into Jira.
    console.error('cutrecall release gate error', ctx.correlationId, (e as Error).message);
    const reason = e instanceof UserError || e instanceof ConflictError ? ` (${e.message})` : '';
    return { result: false, errorMessage: `CutRecall could not check ${key}${reason}. The transition stays blocked until the check succeeds. Retry in a moment. Reference ${ctx.correlationId}.` };
  }
};
