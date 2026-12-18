/** Forge function entry points. Bundled by esbuild into src/index.js before `forge deploy`. */
import Resolver from '@forge/resolver';
import { forgeGraph, forgeJira, forgeKv } from './forge.ts';
import * as svc from './service.ts';
import * as rovo from './rovo.ts';
import { ConflictError, GraphUnavailableError, UserError, type Ctx } from './ports.ts';

const deps: svc.Deps = { kv: forgeKv, jira: forgeJira, graph: forgeGraph };

interface ForgeContext {
  accountId?: string;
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
    correlationId: Math.random().toString(36).slice(2, 12),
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
    if (err.status === 401 || err.status === 403) return { ok: false, error: err.message, code: 'permission' };
    if (e instanceof GraphUnavailableError) return { ok: false, error: `${err.message}. Nothing was changed; the previous graph result still stands.`, code: 'unavailable' };
    console.error('cutrecall resolver error', err.message);
    return { ok: false, error: err.message, code: 'internal' };
  }
}

const resolver = new Resolver();

resolver.define('platformCheck', async ({ context }) =>
  wrap(async () => {
    const c = context as ForgeContext;
    const checks: Record<string, { status: 'verified' | 'failed'; detail: string }> = {};
    try {
      await forgeKv.set('probe:last', new Date().toISOString());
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

resolver.define('getState', async () =>
  wrap(async () => {
    const s = await svc.currentCampaign(deps);
    return s ? { campaign: s.campaign, revision: s.revision, digest: s.digest } : null;
  }),
);

resolver.define('saveCampaign', async ({ payload, context }) =>
  wrap(async () => {
    const p = payload as { campaign: unknown; expectedRevision: number | null; action?: string };
    const ctx = ctxOf(context as ForgeContext);
    const saved = await svc.saveCampaign(deps, ctx, p.campaign, p.expectedRevision ?? null, String(p.action ?? 'save').slice(0, 80));
    // Keep the Release clearance field in step with the saved revision. Best effort: the save already committed.
    let clearance: svc.ClearanceSync | { error: string };
    try {
      clearance = await svc.syncClearance(deps, ctx);
    } catch (e) {
      clearance = { error: (e as Error).message };
    }
    return { ...saved, clearance };
  }),
);

resolver.define('draftFromMessage', async ({ payload, context }) =>
  wrap(async () => {
    const p = payload as { issueKey?: string; text?: string };
    return svc.draftFromMessage(deps, ctxOf(context as ForgeContext), { ...(p.issueKey ? { issueKey: String(p.issueKey) } : {}), ...(p.text ? { text: String(p.text) } : {}), via: 'workbench' });
  }),
);

resolver.define('listDrafts', async () => wrap(() => svc.listDrafts(deps)));

resolver.define('setDraftState', async ({ payload, context }) =>
  wrap(async () => {
    const p = payload as { id?: string; state?: string };
    if (p.state !== 'applied' && p.state !== 'dismissed') throw new UserError('state must be applied or dismissed');
    return svc.setDraftState(deps, ctxOf(context as ForgeContext), String(p.id ?? ''), p.state);
  }),
);

resolver.define('syncClearance', async ({ context }) => wrap(() => svc.syncClearance(deps, ctxOf(context as ForgeContext))));

resolver.define('listProjects', async () => wrap(() => forgeJira.projects()));

resolver.define('previewIncident', async ({ payload, context }) =>
  wrap(async () => {
    const p = payload as { expectedRevision: number; planOptions?: object };
    return svc.previewIncident(deps, ctxOf(context as ForgeContext), p.expectedRevision, p.planOptions ?? {});
  }),
);

resolver.define('commitIncident', async ({ payload, context }) => wrap(() => svc.commitIncident(deps, ctxOf(context as ForgeContext), payload as unknown as svc.CommitInput)));

resolver.define('refreshGraph', async ({ payload, context }) =>
  wrap(async () => {
    const key = String((payload as { issueKey?: string }).issueKey ?? '');
    if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) throw new UserError('Enter a work item key such as LIV-1');
    return svc.refreshGraph(deps, ctxOf(context as ForgeContext), key);
  }),
);

resolver.define('setMapping', async ({ payload }) =>
  wrap(async () => {
    const p = payload as { campaignId: string; issueKey: string; deliveryId?: string };
    return svc.setMapping(deps, p.campaignId, { issueKey: p.issueKey, ...(p.deliveryId ? { deliveryId: p.deliveryId } : {}), source: 'manual' });
  }),
);

resolver.define('assignable', async ({ payload }) =>
  wrap(async () => {
    const p = payload as { projectKey: string; query: string };
    return forgeJira.assignable(p.projectKey, p.query);
  }),
);

resolver.define('evidence', async ({ payload, context }) => wrap(() => svc.evidence(deps, ctxOf(context as ForgeContext), (payload as { integrations?: Record<string, 'verified'> }).integrations ?? {})));

resolver.define('auditTrail', async () =>
  wrap(async () => {
    const s = await svc.currentCampaign(deps);
    return s ? svc.auditTrail(deps, s.campaign.id) : [];
  }),
);

resolver.define('issueContext', async ({ context }) =>
  wrap(async () => {
    const key = (context as ForgeContext).extension?.issue?.key;
    if (!key) throw new UserError('No work item in context');
    return { issueKey: key, ...(await svc.issueContext(deps, key)) };
  }),
);

export const handler = resolver.getDefinitions();
export { handler as resolver };

async function withCampaign<T>(f: (c: NonNullable<Awaited<ReturnType<typeof svc.currentCampaign>>>) => T) {
  const s = await svc.currentCampaign(deps);
  if (!s) return { error: 'No CutRecall campaign is saved on this site yet. Open Apps → CutRecall and load the sample or import timelines.' };
  return f(s);
}

export const rovoTraceExposure = async (payload: { restrictionId?: string }) => withCampaign((s) => rovo.traceExposure(s.campaign, s.revision, payload?.restrictionId || undefined));
export const rovoExplainDelivery = async (payload: { delivery?: string }) => withCampaign((s) => rovo.explainDelivery(s.campaign, s.revision, String(payload?.delivery ?? '')));
export const rovoPreviewRepair = async (payload: { mode?: string }) => withCampaign((s) => rovo.previewRepair(s.campaign, s.revision, payload?.mode));
/** Rovo action (CREATE): draft a restriction from a Jira comment or pasted text. Saves a draft only. */
export const rovoDraftRestriction = async (payload: { issueKey?: string; text?: string; context?: { cloudId?: string; jira?: { issueKey?: string | number } } }, context?: { principal?: { accountId?: string }; accountId?: string }) => {
  try {
    // The user's accountId comes from the invocation context, never from LLM-supplied inputs.
    const accountId = context?.principal?.accountId ?? context?.accountId;
    if (!accountId) return { error: 'No signed-in user; drafts must be attributable.' };
    const ctx: Ctx = { accountId, cloudId: payload?.context?.cloudId ?? '', installation: payload?.context?.cloudId ?? 'unknown', now: () => new Date().toISOString(), correlationId: Math.random().toString(36).slice(2, 12) };
    const fromInput = typeof payload?.issueKey === 'string' && /^[A-Z][A-Z0-9_]+-\d+$/.test(payload.issueKey.trim().toUpperCase()) ? payload.issueKey : undefined;
    const fromView = payload?.context?.jira?.issueKey !== undefined ? String(payload.context.jira.issueKey) : undefined;
    const issueKey = fromInput ?? fromView;
    const stored = await svc.draftFromMessage(deps, ctx, { ...(issueKey ? { issueKey } : {}), ...(payload?.text ? { text: payload.text } : {}), via: 'rovo' });
    const s = await svc.currentCampaign(deps);
    return s ? rovo.describeDraft(s.campaign, s.revision, stored) : { error: 'No campaign saved.' };
  } catch (e) {
    return { error: (e as Error).message };
  }
};
export const rovoListPendingEvidence = async (payload: { delivery?: string }) => withCampaign((s) => rovo.listPendingEvidence(s.campaign, s.revision, payload?.delivery || undefined));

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
  if (!key) return { result: true };
  const ctx: Ctx = {
    accountId: args.user?.accountId ?? 'unknown',
    cloudId: args.context?.cloudId ?? '',
    installation: args.context?.cloudId ?? 'unknown',
    now: () => new Date().toISOString(),
    correlationId: Math.random().toString(36).slice(2, 12),
  };
  try {
    const g = await svc.gateCheck(deps, ctx, key);
    return g.allow ? { result: true } : { result: false, errorMessage: g.message };
  } catch (e) {
    console.error('cutrecall release gate error', (e as Error).message);
    return { result: false, errorMessage: `CutRecall could not check ${key} (${(e as Error).message}). The transition stays blocked until the check succeeds. Retry in a moment.` };
  }
};