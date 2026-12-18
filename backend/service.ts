/**
 * CutRecall backend service. Pure analysis comes from the engine; this layer adds tenant storage,
 * optimistic concurrency, Jira writes with an idempotency ledger, and Teamwork Graph reconciliation.
 * Every consequential write revalidates the analysis server-side against the stored revision.
 */
import {
  analyzeCampaign,
  buildEvidence,
  chainEvent,
  campaignDigest as digestCampaign,
  digestOf,
  decideWrite,
  planRepairs,
  proposeIncident,
  reconcileGraph,
  inclusiveLabel,
  pathSummary,
  type AuditEvent,
  type Campaign,
  type GraphDelta,
  type IncidentProposal,
  type LedgerEntry,
  type MediaReport,
  type PlanOptions,
  type WorkLink,
} from '../packages/engine/src/index.ts';
import { ConflictError, UserError, type Ctx, type GraphPort, type JiraPort, type Kv } from './ports.ts';

const MAX_CHUNK = 180_000;

interface Head {
  readonly revision: number;
  readonly digest: string;
  readonly chunks: number;
  readonly reports: readonly string[];
  readonly savedAt: string;
  readonly savedBy: string;
}

export interface Deps {
  readonly kv: Kv;
  readonly jira?: JiraPort;
  readonly graph?: GraphPort;
}

/** Validate an untrusted campaign object at the trust boundary. Analysis would also throw on bad shapes. */
export function validateCampaign(c: unknown): Campaign {
  const x = c as Campaign;
  if (!x || typeof x !== 'object' || x.schema !== 'cutrecall.campaign/1') throw new UserError('Not a cutrecall.campaign/1 document');
  for (const k of ['assets', 'edits', 'deliveries', 'restrictions', 'alternates', 'manifests', 'mediaReports', 'approvals'] as const)
    if (!Array.isArray(x[k])) throw new UserError(`campaign.${k} must be an array`);
  if (typeof x.id !== 'string' || !/^[A-Za-z0-9_.-]{1,64}$/.test(x.id)) throw new UserError('campaign.id must be 1-64 safe characters');
  if (x.edits.length > 2000 || x.deliveries.length > 500) throw new UserError('Campaign too large for one record');
  analyzeCampaign(x); // throws on cycles in IDs, duplicate occurrences, invalid instants
  return x;
}

export async function loadCampaign(d: Deps, id: string): Promise<{ campaign: Campaign; revision: number; digest: string } | null> {
  const head = await d.kv.get<Head>(`campaign:${id}:head`);
  if (!head) return null;
  let text = '';
  for (let i = 0; i < head.chunks; i++) text += (await d.kv.get<string>(`campaign:${id}:r${head.revision}:c${i}`)) ?? '';
  const core = JSON.parse(text) as Omit<Campaign, 'mediaReports'>;
  const reports: MediaReport[] = [];
  for (const sha of head.reports) {
    const r = await d.kv.get<MediaReport>(`report:${sha}`);
    if (r) reports.push(r);
  }
  const campaign = { ...core, mediaReports: reports };
  if (reports.length !== head.reports.length || digestCampaign(campaign) !== head.digest) {
    throw new UserError('Saved project data is incomplete or inconsistent. Reload before making a release decision.');
  }
  return { campaign, revision: head.revision, digest: head.digest };
}

/**
 * Save a new immutable revision. The revision key is written with FAIL_IF_EXISTS semantics, so two
 * writers that both read revision n cannot both commit n+1.
 */
export async function saveCampaign(d: Deps, ctx: Ctx, input: unknown, expectedRevision: number | null, action: string): Promise<{ revision: number; digest: string }> {
  const c = validateCampaign(input);
  const head = await d.kv.get<Head>(`campaign:${c.id}:head`);
  const current = head?.revision ?? 0;
  if ((expectedRevision ?? 0) !== current) throw new ConflictError(`Campaign changed: you edited revision ${expectedRevision}, current is ${current}. Reload to see the changes.`);
  const revision = current + 1;
  if (!(await d.kv.setIfAbsent(`campaign:${c.id}:r${revision}:lock`, { by: ctx.accountId, at: ctx.now() }))) throw new ConflictError('Another save committed this revision first. Reload and retry.');
  const digest = digestCampaign(c);
  try {
    const { mediaReports, ...core } = c;
    for (const report of mediaReports) {
      const key = `report:${report.sha256}`;
      const existing = await d.kv.get<MediaReport>(key);
      if (!existing) await d.kv.set(key, report);
      else if (digestOf(existing) !== digestOf(report)) throw new UserError('A conflicting media report already exists for this file.');
    }
    const text = JSON.stringify(core);
    const chunks = Math.max(1, Math.ceil(text.length / MAX_CHUNK));
    for (let i = 0; i < chunks; i++) await d.kv.set(`campaign:${c.id}:r${revision}:c${i}`, text.slice(i * MAX_CHUNK, (i + 1) * MAX_CHUNK));
    await d.kv.set(`campaign:${c.id}:head`, { revision, digest, chunks, reports: mediaReports.map(r => r.sha256), savedAt: ctx.now(), savedBy: ctx.accountId } satisfies Head);
  } catch (error) {
    // A failed chunk must not permanently block this revision. Keep the lock if the head write actually committed.
    const published = await d.kv.get<Head>(`campaign:${c.id}:head`);
    if ((published?.revision ?? 0) < revision) await d.kv.delete(`campaign:${c.id}:r${revision}:lock`);
    throw error;
  }
  await d.kv.set('campaign:current', c.id);
  await audit(d, ctx, c.id, action, `revision ${revision}`, head?.digest ?? '', digest);
  return { revision, digest };
}

export async function currentCampaign(d: Deps) {
  const id = await d.kv.get<string>('campaign:current');
  return id ? loadCampaign(d, id) : null;
}

async function audit(d: Deps, ctx: Ctx, campaignId: string, action: string, subject: string, priorDigest: string, newDigest: string): Promise<AuditEvent> {
  const lastSeq = (await d.kv.get<number>(`audit:${campaignId}:seq`)) ?? 0;
  const prev = lastSeq ? await d.kv.get<AuditEvent>(`audit:${campaignId}:${lastSeq}`) : undefined;
  const ev = chainEvent(prev, { at: ctx.now(), actor: ctx.accountId, action, subject, priorDigest, newDigest, correlationId: ctx.correlationId });
  await d.kv.set(`audit:${campaignId}:${ev.seq}`, ev);
  await d.kv.set(`audit:${campaignId}:seq`, ev.seq);
  return ev;
}

export async function auditTrail(d: Deps, campaignId: string, limit = 200): Promise<AuditEvent[]> {
  const n = (await d.kv.get<number>(`audit:${campaignId}:seq`)) ?? 0;
  const out: AuditEvent[] = [];
  for (let i = Math.max(1, n - limit + 1); i <= n; i++) {
    const e = await d.kv.get<AuditEvent>(`audit:${campaignId}:${i}`);
    if (e) out.push(e);
  }
  return out;
}

/** Server-side dry run. Recomputes from the stored revision; never trusts a client-supplied analysis. */
export async function previewIncident(d: Deps, ctx: Ctx, expectedRevision: number, opts: PlanOptions = {}): Promise<{ proposal: IncidentProposal; campaignId: string; campaignDigest: string; revision: number; plan: { cost: number; status: string; chosen: string[] } }> {
  const s = await currentCampaign(d);
  if (!s) throw new UserError('No campaign saved yet. Load the sample or import timelines first.');
  if (s.revision !== expectedRevision) throw new ConflictError(`Campaign is now revision ${s.revision}; you are viewing ${expectedRevision}. Reload before creating work.`);
  const a = analyzeCampaign(s.campaign);
  const plan = planRepairs(s.campaign, opts, a);
  return { proposal: proposeIncident(s.campaign, a, plan, ctx.installation), campaignId: s.campaign.id, campaignDigest: s.digest, revision: s.revision, plan: { cost: plan.solve.cost, status: plan.solve.status, chosen: plan.chosen.map((x) => x.label) } };
}

export interface CommitInput {
  readonly expectedRevision: number;
  readonly incidentRevision: string;
  readonly projectKey: string;
  readonly issueTypeId: string;
  readonly planOptions?: PlanOptions;
  /** Person name -> Jira accountId confirmed by the producer. */
  readonly assignees?: Readonly<Record<string, string>>;
}

export interface CommitResult {
  readonly results: readonly { role: string; summary: string; outcome: 'created' | 'skipped' | 'adopted' | 'manual' | 'failed'; key?: string; detail: string }[];
  readonly links: readonly { from: string; to: string; outcome: 'linked' | 'failed'; detail: string }[];
}

/**
 * Create linked Jira work after explicit confirmation. Each item has a stable idempotency key.
 * A ledger lock (set-if-absent) serializes competing commits; a pending entry is reconciled by
 * searching for its token before any new write, which covers timeouts after a successful create.
 */
export async function commitIncident(d: Deps, ctx: Ctx, input: CommitInput, opts: { searchRetries?: number; sleep?: (ms: number) => Promise<void> } = {}): Promise<CommitResult> {
  if (!d.jira) throw new UserError('Jira is not connected in this environment.');
  const jira = d.jira;
  const { proposal, campaignId, campaignDigest } = await previewIncident(d, ctx, input.expectedRevision, input.planOptions);
  if (proposal.incidentRevision !== input.incidentRevision) throw new ConflictError('The proposed work changed since you reviewed it. Review the new dry run before confirming.');
  const projects = await jira.projects();
  const project = projects.find((p) => p.key === input.projectKey);
  if (!project) throw new UserError(`Project ${input.projectKey} is not accessible to you.`);
  const type = project.issueTypes.find((t) => t.id === input.issueTypeId);
  if (!type) throw new UserError(`Issue type ${input.issueTypeId} is not available in ${input.projectKey}.`);
  const unsupported = type.required.filter((f) => !['summary', 'project', 'issuetype', 'reporter', 'description', 'parent'].includes(f));
  if (unsupported.length) throw new UserError(`Issue type ${type.name} requires fields CutRecall does not fill: ${unsupported.join(', ')}. Choose another type.`);
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const results: CommitResult['results'][number][] = [];
  const keyByIssue = new Map<string, string>();
  for (const issue of proposal.issues) {
    const ledgerKey = `ledger:${issue.idempotencyKey}`;
    const entry = await d.kv.get<LedgerEntry>(ledgerKey);
    if (entry?.state === 'created' && entry.remoteKey) {
      results.push({ role: issue.role, summary: issue.summary, outcome: 'skipped', key: entry.remoteKey, detail: 'already created; not written again' });
      keyByIssue.set(issue.idempotencyKey, entry.remoteKey);
      continue;
    }
    const lock = await d.kv.setIfAbsent(`${ledgerKey}:lock`, { by: ctx.accountId, at: ctx.now(), correlationId: ctx.correlationId });
    if (!lock) {
      results.push({ role: issue.role, summary: issue.summary, outcome: 'manual', detail: 'another commit is writing this item; refresh in a moment' });
      continue;
    }
    try {
      // Re-read after taking the lock. The preceding writer may have just finished.
      const latest = await d.kv.get<LedgerEntry>(ledgerKey);
      if (latest?.state === 'created' && latest.remoteKey) {
        results.push({ role: issue.role, summary: issue.summary, outcome: 'skipped', key: latest.remoteKey, detail: 'already created; not written again' });
        keyByIssue.set(issue.idempotencyKey, latest.remoteKey);
        continue;
      }
      let matches: string[] = [];
      for (let i = 0; i <= (latest ? (opts.searchRetries ?? 3) : 0); i++) {
        matches = await jira.searchToken(input.projectKey, issue.token);
        if (matches.length || !latest) break;
        await sleep(1000);
      }
      const decision = decideWrite(latest, matches);
      if (decision.kind === 'manual') {
        results.push({ role: issue.role, summary: issue.summary, outcome: 'manual', detail: `${decision.why}: ${decision.candidates.join(', ')}` });
        continue;
      }
      if (decision.kind === 'adopt' || decision.kind === 'skip') {
        await d.kv.set(ledgerKey, { key: issue.idempotencyKey, state: 'created', remoteKey: decision.remoteKey, at: ctx.now(), attempts: (latest?.attempts ?? 0) + 1 } satisfies LedgerEntry);
        results.push({ role: issue.role, summary: issue.summary, outcome: decision.kind === 'adopt' ? 'adopted' : 'skipped', key: decision.remoteKey, detail: decision.why });
        keyByIssue.set(issue.idempotencyKey, decision.remoteKey);
        continue;
      }
      await d.kv.set(ledgerKey, { key: issue.idempotencyKey, state: 'pending', at: ctx.now(), attempts: (latest?.attempts ?? 0) + 1 } satisfies LedgerEntry);
      const fields: Record<string, unknown> = {
        project: { key: input.projectKey },
        issuetype: { id: input.issueTypeId },
        summary: issue.summary.length <= 250 ? issue.summary : issue.summary.slice(0, 229) + '… [' + issue.token + ']',
        description: adf(issue.description),
      };
      if (type.fields.includes('labels')) fields['labels'] = ['cutrecall', issue.token];
      const accountId = issue.assignee ? input.assignees?.[issue.assignee.name] ?? issue.assignee.accountId : undefined;
      if (accountId && type.fields.includes('assignee')) fields['assignee'] = { accountId };
      const created = await jira.create(fields);
      await d.kv.set(ledgerKey, { key: issue.idempotencyKey, state: 'created', remoteKey: created.key, at: ctx.now(), attempts: (entry?.attempts ?? 0) + 1 } satisfies LedgerEntry);
      results.push({ role: issue.role, summary: issue.summary, outcome: 'created', key: created.key, detail: accountId ? 'assigned' : issue.assignee ? `${issue.assignee.name} not mapped to a Jira account; left unassigned` : 'unassigned' });
      keyByIssue.set(issue.idempotencyKey, created.key);
    } catch (e) {
      // Leave the entry pending: the next attempt searches for the token before writing again.
      results.push({ role: issue.role, summary: issue.summary, outcome: 'failed', detail: (e as Error).message });
    } finally {
      await d.kv.delete(`${ledgerKey}:lock`);
    }
  }
  const links: CommitResult['links'][number][] = [];
  const recall = keyByIssue.get(proposal.issues.find(i => i.role === 'recall')?.idempotencyKey ?? '');
  if (recall) {
    const types = await jira.linkTypes();
    const rel = types.find((t) => /^relates( to)?$/i.test(t.name));
    for (const issue of proposal.issues) {
      const from = keyByIssue.get(issue.idempotencyKey);
      if (!from) continue;
      const targets = issue.role === 'recall' ? issue.linkTo : [recall, ...issue.linkTo];
      for (const to of targets) {
        if (to === from) continue;
        if (!rel) {
          links.push({ from, to, outcome: 'failed', detail: 'No neutral Relates link type was available.' });
          continue;
        }
        const lk = `link:${from}:${to}`;
        if (await d.kv.get(lk)) continue;
        try {
          await jira.link(rel.name, from, to);
          await d.kv.set(lk, { at: ctx.now() });
          links.push({ from, to, outcome: 'linked', detail: rel.name });
        } catch (e) {
          links.push({ from, to, outcome: 'failed', detail: (e as Error).message });
        }
      }
    }
  }
  // A different user may have opened another campaign while Jira was processing the request.
  await d.kv.set(`incident:${campaignId}:${proposal.incidentRevision}`, { at: ctx.now(), results, links, projectKey: input.projectKey });
  for (const issue of proposal.issues) {
    const remoteKey = keyByIssue.get(issue.idempotencyKey);
    if (remoteKey) await d.kv.set(`issue:${remoteKey}`, {
      campaignId, incidentRevision: proposal.incidentRevision, role: issue.role, summary: issue.summary,
      ...((issue.role === 'review' || issue.role === 'export') ? { deliveryId: issue.subject.slice('delivery:'.length) } : {}),
    });
  }
  await audit(d, ctx, campaignId, 'jira.commit', `${results.filter((r) => r.outcome === 'created').length} created, ${results.filter((r) => r.outcome !== 'created').length} other`, campaignDigest, campaignDigest);
  return { results, links };
}

function adf(text: string) {
  return { type: 'doc', version: 1, content: text.split('\n\n').map((p) => ({ type: 'paragraph', content: p ? [{ type: 'text', text: p }] : [] })) };
}

export interface GraphRun {
  readonly at: string;
  readonly query: string;
  readonly campaignIssue: string;
  readonly ari: string;
  readonly accountId: string;
  readonly returnedKeys: readonly string[];
  readonly delta: GraphDelta;
  readonly errors: readonly unknown[];
  /** The graph had more results than one page; removals were not inferred from this run. */
  readonly truncated: boolean;
  readonly source: 'teamwork-graph';
}

/** Read related delivery work through the real Teamwork Graph and reconcile it with the campaign. */
export async function refreshGraph(d: Deps, ctx: Ctx, campaignIssueKey: string): Promise<GraphRun> {
  if (!d.graph || !d.jira) throw new UserError('Teamwork Graph is not connected in this environment.');
  const s = await currentCampaign(d);
  if (!s) throw new UserError('No campaign saved yet.');
  const issue = await d.jira.issue(campaignIssueKey);
  if (!issue) throw new UserError(`Work item ${campaignIssueKey} is not visible to you.`);
  const ari = `ari:cloud:jira:${ctx.cloudId}:issue/${issue.id}`;
  const res = await d.graph.hierarchy(ari, ['LINKED', 'CHILD']);
  const prev = (await d.kv.get<string[]>(`graph:${s.campaign.id}:${campaignIssueKey}:keys`)) ?? [];
  const mappings = (await d.kv.get<WorkLink[]>(`mappings:${s.campaign.id}`)) ?? [];
  const full = reconcileGraph(s.campaign, prev, res.items, mappings);
  // A truncated page cannot prove that a link was removed: report no removals and keep the old keys in the baseline.
  const partial = !!res.truncated || res.errors.length > 0;
  const delta = partial ? { ...full, removed: [] } : full;
  const baseline = partial ? [...new Set([...prev, ...res.items.map((i) => i.key)])] : res.items.map((i) => i.key);
  await d.kv.set(`graph:${s.campaign.id}:${campaignIssueKey}:keys`, baseline);
  const run: GraphRun = { at: ctx.now(), query: 'jiraWorkItemHierarchy(kinds: [LINKED, CHILD])', campaignIssue: campaignIssueKey, ari, accountId: ctx.accountId, returnedKeys: res.items.map((i) => i.key), delta, errors: res.errors, truncated: partial, source: 'teamwork-graph' };
  await d.kv.set(`graphrun:${s.campaign.id}:latest`, run);
  return run;
}

export async function setMapping(d: Deps, campaignId: string, link: WorkLink): Promise<WorkLink[]> {
  if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(link.issueKey)) throw new UserError('Issue key must look like PROJ-123');
  const list = ((await d.kv.get<WorkLink[]>(`mappings:${campaignId}`)) ?? []).filter((m) => m.issueKey !== link.issueKey);
  list.push(link);
  await d.kv.set(`mappings:${campaignId}`, list);
  return list;
}

export async function evidence(d: Deps, ctx: Ctx, integrations: Record<string, 'verified' | 'unverified' | 'disconnected' | 'failed'>) {
  const s = await currentCampaign(d);
  if (!s) throw new UserError('No campaign saved yet.');
  const a = analyzeCampaign(s.campaign);
  const plan = planRepairs(s.campaign, {}, a);
  const run = await d.kv.get<GraphRun>(`graphrun:${s.campaign.id}:latest`);
  return buildEvidence(s.campaign, a, plan, { generatedAt: ctx.now(), audit: await auditTrail(d, s.campaign.id), integrations, ...(run ? { graph: { at: run.at, query: run.query, delta: run.delta, source: run.source } } : {}) });
}

/** What the issue panel shows for one work item. */
export async function issueContext(d: Deps, issueKey: string) {
  const generated = await d.kv.get<{ campaignId: string; deliveryId?: string; role: string; summary: string }>(`issue:${issueKey}`);
  const s = generated ? await loadCampaign(d, generated.campaignId) : await currentCampaign(d);
  if (!s) return { campaign: null };
  const a = analyzeCampaign(s.campaign);
  const mappings = (await d.kv.get<WorkLink[]>(`mappings:${s.campaign.id}`)) ?? [];
  const deliveryIds = new Set([...s.campaign.deliveries.filter((x) => x.jira?.key === issueKey).map((x) => x.id), ...mappings.filter((m) => m.issueKey === issueKey && m.deliveryId).map((m) => m.deliveryId!)]);
  const rows = a.deliveries.filter((x) => generated ? !generated.deliveryId || generated.deliveryId === x.delivery.id : deliveryIds.has(x.delivery.id));
  return {
    campaign: { id: s.campaign.id, label: s.campaign.label, revision: s.revision, synthetic: s.campaign.synthetic },
    generated,
    deliveries: rows.map((x) => ({ id: x.delivery.id, label: x.delivery.label, status: x.status, statusLabel: x.label, headline: x.headline, output: x.affectedSpans.map(inclusiveLabel), nextAction: x.nextAction, owner: x.nextOwner?.name ?? null, path: x.violations[0] ? pathSummary(x.violations[0].path) : null })),
  };
}
