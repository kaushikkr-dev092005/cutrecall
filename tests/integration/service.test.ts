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
  const p = await svc.previewIncident(deps, ctx(), revision);
  return svc.commitIncident(deps, ctx(), { expectedRevision: revision, incidentRevision: p.proposal.incidentRevision, projectKey: 'LIV', issueTypeId: '10001' }, { sleep: async () => {} });
}

describe('storage and concurrency', () => {
  it('round-trips a campaign with chunked storage and separate media reports', async () => {
    const { deps, saved } = await setup();
    const s = await svc.currentCampaign(deps);
    expect(s!.revision).toBe(saved.revision);
    expect(s!.digest).toBe(saved.digest);
    expect(s!.campaign.mediaReports.length).toBe(10);
  });

  it('rejects a save based on an old revision', async () => {
    const { deps } = await setup();
    await svc.saveCampaign(deps, ctx(), sample(), 1, 'edit');
    await expect(svc.saveCampaign(deps, ctx(), sample(), 1, 'edit')).rejects.toThrow(/changed/);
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
    const p = await svc.previewIncident(deps, ctx(), saved.revision);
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

  it('a real failure leaves the item pending and the retry creates it once', async () => {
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
    const p = await svc.previewIncident(deps, ctx(), saved.revision);
    await svc.saveCampaign(deps, ctx(), setRestrictionSpan(sample(), 'embargo-7', 240, 254), saved.revision, 'edit');
    await expect(svc.commitIncident(deps, ctx(), { expectedRevision: saved.revision, incidentRevision: p.proposal.incidentRevision, projectKey: 'LIV', issueTypeId: '10001' })).rejects.toThrow(/revision/);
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
