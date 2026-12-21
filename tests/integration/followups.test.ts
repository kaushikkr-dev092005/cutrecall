/**
 * Jira-side decisions after the hardening merge: what the validator, the Release clearance field
 * and the issue panel are computed from, the policy-source review hook, and retiring a mapping.
 * Contract tests with fakes.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as svc from '../../backend/service.ts';
import { loadSample, setAsOf, verifyChain, type Campaign, type SampleBundle } from '../../packages/engine/src/index.ts';
import { FakeGraph, FakeJira, MemKv, ctx } from './fakes.ts';
import { ConflictError, UserError } from '../../backend/ports.ts';

const read = (name: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'static', 'workbench', 'public', 'samples', `${name}.json`), 'utf8')) as SampleBundle;
const racing = () => loadSample(read('racing')).campaign;
const ID = 'sample-livery-reveal';
// Behind the scenes is planned for 18:15 IST, after the 18:00 lift, with a decoded-match render.
const BTS_PLANNED = '2026-12-20T12:45:00Z';
const at = (now: string, accountId = 'acc-1') => ({ ...ctx(accountId), now: () => now });
const deps = () => ({ kv: new MemKv(), jira: new FakeJira(), graph: new FakeGraph() });
const recorded = (c: Campaign): Campaign => ({ ...c, approvals: c.approvals.map((a) => ({ ...a, reviewer: { ...a.reviewer, accountId: 'acc-reviewer' } })) });

async function saved(c: Campaign) {
  const d = deps();
  const s = await svc.saveCampaign(d, ctx(), c, null, 'load sample');
  await svc.setMapping(d, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' });
  await svc.setMapping(d, ID, { issueKey: 'LIV-4', deliveryId: 'bts', source: 'manual' });
  return { d, s, target: { campaignId: ID, expectedRevision: s.revision, digest: s.digest } };
}

describe('approvals that count on the Jira side', () => {
  it('an approval with no recorded Jira account does not open the gate, and the refusal says why', async () => {
    const { d } = await saved(racing());
    const g = await svc.gateCheck(d, at(BTS_PLANNED), 'LIV-4');
    expect(g.allow).toBe(false);
    expect(g.lines[0]).toMatchObject({ deliveryId: 'bts', clearance: 'Awaiting approval', blocks: true });
    expect(g.message).toMatch(/Marco Bellini/);
    expect(g.message).toMatch(/no Jira account/);
  });

  it('the same delivery passes once its approval is recorded for an account', async () => {
    const { d } = await saved(recorded(racing()));
    const g = await svc.gateCheck(d, at(BTS_PLANNED), 'LIV-4');
    expect(g.allow).toBe(true);
    expect(g.lines[0]).toMatchObject({ deliveryId: 'bts', clearance: 'Clear' });
  });

  it('the Release clearance field and the issue panel agree with the gate', async () => {
    const plain = await saved(racing());
    const sync = await svc.syncClearance(plain.d, at(BTS_PLANNED), { campaignId: ID, revision: plain.s.revision, digest: plain.s.digest });
    expect(sync.updated).toContainEqual({ key: 'LIV-4', value: 'Awaiting approval' });
    const panel = await svc.issueContext(plain.d, 'LIV-4', at(BTS_PLANNED));
    expect(panel.deliveries?.[0]).toMatchObject({ id: 'bts', clearance: 'Awaiting approval' });

    const real = await saved(recorded(racing()));
    const sync2 = await svc.syncClearance(real.d, at(BTS_PLANNED), { campaignId: ID, revision: real.s.revision, digest: real.s.digest });
    expect(sync2.updated).toContainEqual({ key: 'LIV-4', value: 'Clear' });
  });
});

describe('the issue panel shows real-time status', () => {
  it('a saved simulation clock does not turn a hold into Published in the panel', async () => {
    const { d } = await saved(setAsOf(racing(), '2026-12-20T13:30:00Z'));
    const panel = await svc.issueContext(d, 'LIV-1', at('2026-12-20T11:00:00Z'));
    expect(panel.deliveries?.[0]).toMatchObject({ id: 'launch', clearance: 'Hold', status: 'hold' });
  });
});

describe('policy source review reaches the gate', () => {
  const bound = (c: Campaign): Campaign => ({ ...c, restrictions: c.restrictions.map((r) => ({ ...r, evidence: { kind: 'confluence' as const, ref: '101', revision: '1', excerpt: 'No public use of the new livery before the sponsor reveal.' } })) });

  it('a delivery that depends on a Confluence-bound rule nobody has checked is refused with that reason', async () => {
    const { d } = await saved(bound(recorded(racing())));
    const g = await svc.gateCheck(d, at(BTS_PLANNED), 'LIV-4');
    expect(g.allow).toBe(false);
    expect(g.lines[0]).toMatchObject({ deliveryId: 'bts', blocks: true, clearance: 'Review required' });
    expect(g.message).toMatch(/polic/i);
    const panel = await svc.issueContext(d, 'LIV-4', at(BTS_PLANNED));
    expect(panel.deliveries?.[0]?.policyReview).toMatch(/polic/i);
  });

  it('a campaign with no Confluence binding is decided exactly as before', async () => {
    const { d } = await saved(recorded(racing()));
    expect((await svc.gateCheck(d, at(BTS_PLANNED), 'LIV-4')).allow).toBe(true);
    const panel = await svc.issueContext(d, 'LIV-4', at(BTS_PLANNED));
    expect(panel.deliveries?.[0]?.policyReview ?? null).toBeNull();
  });
});

describe('retiring a mapping', () => {
  it('removes the mapping and releases the work item, with an audit event', async () => {
    const { d, target } = await saved(recorded(racing()));
    expect((await svc.gateCheck(d, at('2026-12-20T11:00:00Z'), 'LIV-1')).allow).toBe(false);
    const left = await svc.retireMapping(d, ctx(), { ...target, issueKey: 'LIV-1', previous: 'launch' });
    expect(left.map((m) => m.issueKey)).toEqual(['LIV-4']);
    expect(await d.kv.get('mapped-campaign:LIV-1')).toBeUndefined();
    // No longer linked to any delivery, so the validator leaves it alone.
    const g = await svc.gateCheck(d, at('2026-12-20T11:00:00Z'), 'LIV-1');
    expect(g).toMatchObject({ allow: true, lines: [] });
    const trail = await svc.auditTrail(d, ID);
    expect(trail.at(-1)).toMatchObject({ action: 'mapping.retired', actor: 'acc-1' });
    expect(trail.at(-1)!.subject).toContain('LIV-1');
    expect(verifyChain(trail).ok).toBe(true);
  });

  it('refuses a stale review, an unknown mapping and a different revision', async () => {
    const { d, target } = await saved(recorded(racing()));
    await expect(svc.retireMapping(d, ctx(), { ...target, issueKey: 'LIV-1', previous: 'short' })).rejects.toThrow(ConflictError);
    await expect(svc.retireMapping(d, ctx(), { ...target, issueKey: 'LIV-9', previous: 'launch' })).rejects.toThrow(UserError);
    await expect(svc.retireMapping(d, ctx(), { ...target, expectedRevision: target.expectedRevision + 1, issueKey: 'LIV-1', previous: 'launch' })).rejects.toThrow(ConflictError);
    expect((await d.kv.get<{ issueKey: string }[]>(`mappings:${ID}`))!.map((m) => m.issueKey).sort()).toEqual(['LIV-1', 'LIV-4']);
  });

  it('keeps the binding while the saved campaign itself links the work item', async () => {
    const c = recorded(racing());
    const linked: Campaign = { ...c, deliveries: c.deliveries.map((x) => (x.id === 'launch' ? { ...x, jira: { key: 'LIV-1', source: 'manual' as const } } : x)) };
    const d = deps();
    const s = await svc.saveCampaign(d, ctx(), linked, null, 'load sample');
    await d.kv.set('mapped-campaign:LIV-1', ID); // what a reviewed save records for a linked work item
    const target = { campaignId: ID, expectedRevision: s.revision, digest: s.digest };
    await expect(svc.retireMapping(d, ctx(), { ...target, issueKey: 'LIV-1', previous: null })).rejects.toThrow(/saved campaign links/);
    expect(await d.kv.get('mapped-campaign:LIV-1')).toBe(ID);
  });

  it('a retired work item can be mapped again', async () => {
    const { d, target } = await saved(recorded(racing()));
    await svc.retireMapping(d, ctx(), { ...target, issueKey: 'LIV-1', previous: 'launch' });
    await svc.setMapping(d, ID, { issueKey: 'LIV-1', deliveryId: 'short', source: 'manual' }, null, ctx());
    expect(await d.kv.get('mapped-campaign:LIV-1')).toBe(ID);
  });
});
