import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as svc from '../../backend/service.ts';
import * as rovo from '../../backend/rovo.ts';
import { loadSample, setRestrictionSpan, verifyChain, type SampleBundle, type Campaign } from '../../packages/engine/src/index.ts';
import { FakeGraph, FakeJira, MemKv, ctx } from './fakes.ts';

const bundle = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'static', 'workbench', 'public', 'samples', 'racing.json'), 'utf8')) as SampleBundle;
const sample = () => loadSample(bundle).campaign;

async function setup(c: Campaign = setRestrictionSpan(sample(), 'embargo-7', 240, 253)) {
  const deps = { kv: new MemKv(), jira: new FakeJira(), graph: new FakeGraph() };
  const saved = await svc.saveCampaign(deps, ctx(), c, null, 'load sample');
  return { deps, saved };
}

async function commit(deps: svc.Deps, revision: number) {
  const p = await svc.previewIncident(deps, ctx(), { campaignId: bundle.id, expectedRevision: revision });
  return svc.commitIncident(deps, ctx(), { campaignId: bundle.id, expectedRevision: revision, incidentRevision: p.proposal.incidentRevision, projectKey: 'LIV', issueTypeId: '10001' }, { sleep: async () => {} });
}

describe('storage and concurrency', () => {
  it('round-trips a campaign with chunked storage and separate media reports', async () => {
    const { deps, saved } = await setup();
    const s = await svc.currentCampaign(deps);
    expect(s!.revision).toBe(saved.revision);
    expect(s!.digest).toBe(saved.digest);
    expect(s!.campaign.mediaReports).toEqual(bundle.mediaReports);
  });

  it('recovers after an interrupted chunk write without replacing the last complete revision', async () => {
    const { deps, saved } = await setup();
    const set = deps.kv.set.bind(deps.kv);
    deps.kv.set = async (key, value) => {
      if (key.endsWith(':r2:c0')) throw new Error('storage interruption');
      await set(key, value);
    };
    await expect(svc.saveCampaign(deps, ctx(), sample(), 1, 'save')).rejects.toThrow(/interruption/);
    expect((await svc.currentCampaign(deps))?.digest).toBe(saved.digest);
    deps.kv.set = set;
    expect((await svc.saveCampaign(deps, ctx(), sample(), 1, 'retry')).revision).toBe(2);
  });

  it('refuses to downgrade verification silently when a saved media report is missing', async () => {
    const { deps } = await setup();
    await deps.kv.delete('report:' + sample().mediaReports[0]!.sha256);
    await expect(svc.currentCampaign(deps)).rejects.toThrow(/incomplete/);
  });

  it('rejects a save based on an old revision', async () => {
    const { deps } = await setup();
    await svc.saveCampaign(deps, ctx(), sample(), 1, 'edit');
    await expect(svc.saveCampaign(deps, ctx(), sample(), 1, 'edit')).rejects.toThrow(/changed/);
  });

  it('does not let a new sample bypass an existing revision', async () => {
    const { deps, saved } = await setup();
    await expect(svc.saveCampaign(deps, ctx(), sample(), null, 'load sample')).rejects.toThrow(/changed/);
    expect((await svc.currentCampaign(deps))?.digest).toBe(saved.digest);
  });

  it('rejects malformed campaigns at the trust boundary', async () => {
    const deps = { kv: new MemKv() };
    await expect(svc.saveCampaign(deps, ctx(), { schema: 'nope' }, null, 'x')).rejects.toThrow(/cutrecall.campaign/);
    await expect(svc.saveCampaign(deps, ctx(), { ...sample(), id: '../../etc' }, null, 'x')).rejects.toThrow(/safe characters/);
  });

  it('keeps a valid hash-chained audit trail', async () => {
    const { deps } = await setup();
    await svc.saveCampaign(deps, ctx(), sample(), 1, 'edit');
    const trail = await svc.auditTrail(deps, 'sample-livery-reveal');
    expect(trail.length).toBe(2);
    expect(verifyChain(trail).ok).toBe(true);
    const tampered = [{ ...trail[0]!, actor: 'mallory' }, trail[1]!];
    expect(verifyChain(tampered).ok).toBe(false);
  });
});

describe('Jira coordination contract (fake Jira)', () => {
  it('dry run lists recall, repairs, exports and reviews without writing', async () => {
    const { deps, saved } = await setup();
    const p = await svc.previewIncident(deps, ctx(), { campaignId: bundle.id, expectedRevision: saved.revision });
    expect(p.proposal.issues.map((i) => i.role)).toEqual(['recall', 'repair', 'repair', 'export', 'review', 'export', 'review', 'export', 'review']);
    expect((deps.jira as FakeJira).creates).toBe(0);
    expect(p.plan.cost).toBe(4);
  });

  it('creates linked work once; a repeated commit writes nothing new', async () => {
    const { deps, saved } = await setup();
    const first = await commit(deps, saved.revision);
    expect(first.results.every((r) => r.outcome === 'created')).toBe(true);
    const jira = deps.jira as FakeJira;
    const n = jira.issues.length;
    const linksN = jira.links.length;
    const second = await commit(deps, saved.revision);
    expect(second.results.every((r) => r.outcome === 'skipped')).toBe(true);
    expect(jira.issues.length).toBe(n);
    expect(jira.links.length).toBe(linksN);
  });

  it('links each export and review to the recall and keeps the panel on its delivery after switching campaigns', async () => {
    const { deps, saved } = await setup();
    const preview = await svc.previewIncident(deps, ctx(), { campaignId: bundle.id, expectedRevision: saved.revision });
    const created = await commit(deps, saved.revision);
    expect(created.links).toHaveLength(created.results.length - 1);
    expect(new Set(created.links.map(l => l.from)).size).toBe(created.links.length);
    expect(preview.proposal.expectedWrites).toBe(created.results.length + created.links.length);
    await svc.saveCampaign(deps, ctx(), { ...sample(), id: 'other' }, null, 'switch');
    const work = created.results.find(r => r.role === 'export' && r.summary.includes('Sponsor bumper'))!;
    const panel = await svc.issueContext(deps, work.key!);
    expect(panel.campaign?.id).toBe('sample-livery-reveal');
    expect(panel.deliveries?.map(d => d.id)).toEqual(['bumper']);
  });

  it('proposes no Jira work when all deliveries are clear', async () => {
    const { deps, saved } = await setup(setRestrictionSpan(sample(), 'embargo-7', 0, 12));
    const preview = await svc.previewIncident(deps, ctx(), { campaignId: bundle.id, expectedRevision: saved.revision });
    expect(preview.proposal.issues).toEqual([]);
    expect(preview.proposal.expectedWrites).toBe(0);
  });

  it('releases the write lock after a token lookup fails', async () => {
    const { deps, saved } = await setup();
    const jira = deps.jira;
    const search = jira.searchToken.bind(jira);
    jira.searchToken = async () => { throw new Error('search unavailable'); };
    const failed = await commit(deps, saved.revision);
    expect(failed.results.every(r => r.outcome === 'failed')).toBe(true);
    jira.searchToken = search;
    const retry = await commit(deps, saved.revision);
    expect(retry.results.every(r => r.outcome === 'created')).toBe(true);
  });

  it('a timeout after a successful create is reconciled by token search, not duplicated', async () => {
    const { deps, saved } = await setup();
    const jira = deps.jira as FakeJira;
    jira.timeoutAfterCreate.add(2);
    jira.searchLag = 0;
    const first = await commit(deps, saved.revision);
    expect(first.results.filter((r) => r.outcome === 'failed').length).toBe(1);
    const before = jira.issues.length;
    jira.searchLag = 2; // search index is behind; the retry loop waits for it
    const second = await commit(deps, saved.revision);
    expect(second.results.filter((r) => r.outcome === 'adopted').length).toBe(1);
    expect(jira.issues.length).toBe(before);
  });

  it('a confirmed Jira rejection allows one retry', async () => {
    const { deps, saved } = await setup();
    const jira = deps.jira as FakeJira;
    jira.failCreate.add(3);
    const first = await commit(deps, saved.revision);
    expect(first.results.filter((r) => r.outcome === 'failed').length).toBe(1);
    const second = await commit(deps, saved.revision);
    expect(second.results.filter((r) => r.outcome === 'created').length).toBe(1);
    const tokens = jira.issues.map((i) => String(i.fields['summary']).match(/CR-[0-9a-f]{10}/)![0]);
    expect(new Set(tokens).size).toBe(tokens.length);
  });

  it('two concurrent commits produce no duplicate work items', async () => {
    const { deps, saved } = await setup();
    await Promise.all([commit(deps, saved.revision), commit(deps, saved.revision)]);
    await commit(deps, saved.revision);
    const jira = deps.jira as FakeJira;
    const tokens = jira.issues.map((i) => String(i.fields['summary']).match(/CR-[0-9a-f]{10}/)![0]);
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(tokens.length).toBe(9);
  });

  it('refuses to commit when the campaign changed after the dry run', async () => {
    const { deps, saved } = await setup();
    const p = await svc.previewIncident(deps, ctx(), { campaignId: bundle.id, expectedRevision: saved.revision });
    await svc.saveCampaign(deps, ctx(), setRestrictionSpan(sample(), 'embargo-7', 240, 254), saved.revision, 'edit');
    await expect(svc.commitIncident(deps, ctx(), { campaignId: bundle.id, expectedRevision: saved.revision, incidentRevision: p.proposal.incidentRevision, projectKey: 'LIV', issueTypeId: '10001' })).rejects.toThrow(/revision/);
  });

  it('refuses a project the user cannot access', async () => {
    const { deps, saved } = await setup();
    (deps.jira as FakeJira).denyProjects = true;
    await expect(commit(deps, saved.revision)).rejects.toThrow(/not accessible/);
  });
});

describe('Teamwork Graph reconciliation contract (fake graph)', () => {
  it('a new link joins a mapped delivery, unmapped goes to triage, a removed link opens reconciliation', async () => {
    const { deps } = await setup();
    const g = deps.graph as FakeGraph;
    await svc.setMapping(deps, 'sample-livery-reveal', { issueKey: 'LIV-2', deliveryId: 'bumper', source: 'manual' });
    g.items = [{ ari: 'ari:1', key: 'LIV-2' }];
    let run = await svc.refreshGraph(deps, ctx(), 'LIV-1');
    expect(run.delta.joined.map((j) => j.deliveryId)).toEqual(['bumper']);
    g.items = [{ ari: 'ari:1', key: 'LIV-2' }, { ari: 'ari:3', key: 'LIV-3' }];
    run = await svc.refreshGraph(deps, ctx(), 'LIV-1');
    expect(run.delta.triage.map((t) => t.key)).toEqual(['LIV-3']);
    g.items = [{ ari: 'ari:3', key: 'LIV-3' }];
    run = await svc.refreshGraph(deps, ctx(), 'LIV-1');
    expect(run.delta.removed).toEqual([{ key: 'LIV-2', deliveryId: 'bumper' }]);
    expect(run.ari).toBe('ari:cloud:jira:cloud-1:issue/1001');
  });

  it('a graph outage changes nothing: no removals and the baseline survives for the next run', async () => {
    const { deps } = await setup();
    const g = deps.graph as FakeGraph;
    await svc.setMapping(deps, 'sample-livery-reveal', { issueKey: 'LIV-2', deliveryId: 'bumper', source: 'manual' });
    g.items = [{ ari: 'ari:1', key: 'LIV-2' }];
    await svc.refreshGraph(deps, ctx(), 'LIV-1');
    g.down = 'Teamwork Graph query failed with HTTP 503';
    await expect(svc.refreshGraph(deps, ctx(), 'LIV-1')).rejects.toMatchObject({ code: 'unavailable' });
    g.down = null;
    const run = await svc.refreshGraph(deps, ctx(), 'LIV-1');
    expect(run.delta.removed).toEqual([]);
    expect(run.returnedKeys).toEqual(['LIV-2']);
  });

  it('a truncated page never reports a removal, and a later full page still does', async () => {
    const { deps } = await setup();
    const g = deps.graph as FakeGraph;
    await svc.setMapping(deps, 'sample-livery-reveal', { issueKey: 'LIV-2', deliveryId: 'bumper', source: 'manual' });
    g.items = [{ ari: 'ari:1', key: 'LIV-2' }];
    await svc.refreshGraph(deps, ctx(), 'LIV-1');
    g.items = [{ ari: 'ari:3', key: 'LIV-3' }];
    g.truncated = true;
    let run = await svc.refreshGraph(deps, ctx(), 'LIV-1');
    expect(run.truncated).toBe(true);
    expect(run.delta.removed).toEqual([]);
    g.truncated = false;
    run = await svc.refreshGraph(deps, ctx(), 'LIV-1');
    expect(run.delta.removed).toEqual([{ key: 'LIV-2', deliveryId: 'bumper' }]);
  });
});

describe('Rovo actions answer from engine results', () => {
  it('explains why the bumper is blocked with exact frames', () => {
    const c = setRestrictionSpan(sample(), 'embargo-7', 240, 253);
    const r = rovo.explainDelivery(c, 3, 'bumper') as unknown as { status: string; headline: string; reasons: string[] };
    expect(r.status).toBe('Hold');
    expect(r.headline).toMatch(/output 24/);
    expect(r.reasons.join(' ')).toMatch(/frames 252/);
  });
  it('asks which delivery when the name is ambiguous or unknown', () => {
    expect((rovo.explainDelivery(sample(), 1, 'teaser') as { error: string }).error).toMatch(/Ask the user/);
  });
  it('preview is labeled simulated and never writes', () => {
    const r = rovo.previewRepair(sample(), 1) as { simulated: boolean; cost: number };
    expect(r.simulated).toBe(true);
    expect(r.cost).toBe(3);
  });
  it('lists pending evidence', () => {
    const r = rovo.listPendingEvidence(setRestrictionSpan(sample(), 'embargo-7', 240, 253), 1) as { pending: string[] };
    expect(r.pending.some((p) => /Sponsor bumper: hold at output 24/.test(p))).toBe(true);
  });
});

describe('Jira retry and assignment safeguards', () => {
  it('never repeats an uncertain write while Jira indexing still hides its token', async () => {
    const { deps, saved } = await setup();
    deps.jira.timeoutAfterCreate.add(1);
    await commit(deps, saved.revision);
    const n = deps.jira.creates;
    deps.jira.searchLag = 1000;
    const retry = await commit(deps, saved.revision);
    expect(retry.results[0]?.outcome).toBe('manual');
    expect(deps.jira.creates).toBe(n);
    deps.jira.searchLag = 0;
    expect((await commit(deps, saved.revision)).results[0]?.outcome).toBe('adopted');
    expect(deps.jira.creates).toBe(n);
  });

  it('refuses an unassignable account before any writes and explicitly leaves unresolved owners unassigned', async () => {
    const { deps, saved } = await setup();
    const target = { campaignId: bundle.id, expectedRevision: saved.revision };
    const { proposal } = await svc.previewIncident(deps, ctx(), target);
    const input = { ...target, projectKey: 'LIV', issueTypeId: '10001', incidentRevision: proposal.incidentRevision };
    const owner = proposal.issues[0]!.assignee!.name;
    await expect(svc.commitIncident(deps, ctx(), { ...input, assignees: { [owner]: 'wrong' } })).rejects.toThrow(/assignable/);
    expect(deps.jira.creates).toBe(0);
    deps.jira.assignable = async () => [{ displayName: owner, accountId: 'reviewed' }];
    await svc.commitIncident(deps, ctx(), { ...input, assignees: { [owner]: 'reviewed' } });
    expect(deps.jira.issues[0]!.fields['assignee']).toEqual({ accountId: 'reviewed' });
    expect(deps.jira.issues.some(x => x.fields['assignee'] === null)).toBe(true);
  });

  it('never reveals a past work item that is now hidden from the current viewer', async () => {
    const { deps, saved } = await setup();
    await commit(deps, saved.revision);
    deps.jira.issue = async () => null;
    await expect(commit(deps, saved.revision)).rejects.toThrow(/no longer visible/);
  });
});

it('keeps confirmed incident writes on the reviewed campaign when a second viewer saves another project', async () => {
  const { deps, saved } = await setup();
  const target = { campaignId: bundle.id, expectedRevision: saved.revision, digest: saved.digest };
  const { proposal } = await svc.previewIncident(deps, ctx(), target);
  await svc.saveCampaign(deps, ctx('second'), { ...sample(), id: 'other' }, null, 'switch');
  const result = await svc.commitIncident(deps, ctx(), { ...target, incidentRevision: proposal.incidentRevision, projectKey: 'LIV', issueTypeId: '10001' });
  expect(result.results).toHaveLength(proposal.issues.length);
  expect((await svc.issueContext(deps, result.results[0]!.key!, ctx())).campaign?.id).toBe(bundle.id);
  expect((await svc.auditTrail(deps, 'other')).map(x => x.action)).toEqual(['switch']);
});
