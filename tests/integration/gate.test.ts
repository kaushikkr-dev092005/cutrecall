/** Release Gate and Release clearance, through the service with in-memory fakes. Contract only. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as svc from '../../backend/service.ts';
import { campaignDigest, loadSample, verifyChain, type SampleBundle } from '../../packages/engine/src/index.ts';
import { FakeGraph, FakeJira, MemKv, ctx } from './fakes.ts';

const bundle = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'static', 'workbench', 'public', 'samples', 'racing.json'), 'utf8')) as SampleBundle;
const at = (now: string) => ({ ...ctx(), now: () => now });

async function setup() {
  const deps = { kv: new MemKv(), jira: new FakeJira(), graph: new FakeGraph() };
  // The sample's approvals name a fictional reviewer with no Jira account, which the Jira side does not count.
  // These tests are about a delivery that is really approved, so the approvals are recorded for an account.
  const sample = loadSample(bundle).campaign;
  const campaign = { ...sample, approvals: sample.approvals.map((a) => ({ ...a, reviewer: { ...a.reviewer, accountId: 'acc-reviewer' } })) };
  const saved = await svc.saveCampaign(deps, ctx(), campaign, null, 'load sample');
  await svc.setMapping(deps, 'sample-livery-reveal', { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' });
  await svc.setMapping(deps, 'sample-livery-reveal', { issueKey: 'LIV-2', deliveryId: 'bumper', source: 'manual' });
  return { deps, saved };
}

describe('release gate (validator service)', () => {
  it('refuses a held delivery with the exact frames and records the refusal in the audit trail', async () => {
    const { deps } = await setup();
    const g = await svc.gateCheck(deps, at('2026-12-20T12:15:00Z'), 'LIV-1');
    expect(g.allow).toBe(false);
    expect(g.message).toContain('output frames 204–215 show cam07@1 frames 240–251');
    const trail = await svc.auditTrail(deps, 'sample-livery-reveal');
    expect(trail.at(-1)!.action).toBe('gate.refused');
    expect(trail.at(-1)!.subject).toBe('LIV-1: launch Hold');
    expect(verifyChain(trail).ok).toBe(true);
  });

  it('allows a clear delivery at its slot, and work items that are not linked', async () => {
    const { deps } = await setup();
    expect((await svc.gateCheck(deps, at('2026-12-20T12:25:00Z'), 'LIV-2')).allow).toBe(true);
    expect((await svc.gateCheck(deps, at('2026-12-20T12:25:00Z'), 'LIV-77')).allow).toBe(true);
  });

  it('allows everything when no campaign is saved', async () => {
    const deps = { kv: new MemKv(), jira: new FakeJira(), graph: new FakeGraph() };
    expect((await svc.gateCheck(deps, ctx(), 'LIV-1')).allow).toBe(true);
  });
});

describe('media report upgrade', () => {
  it('a newer report for the same file (crop regions added) replaces the stored one, and reload round-trips', async () => {
    const deps = { kv: new MemKv(), jira: new FakeJira(), graph: new FakeGraph() };
    const c = loadSample(bundle).campaign;
    // An older save, made before crop-region hashes existed.
    const old = { ...c, mediaReports: c.mediaReports.map(({ regions: _r, regionDhash: _d, ...rest }) => rest) };
    const first = await svc.saveCampaign(deps, ctx(), old, null, 'old build');
    await svc.saveCampaign(deps, ctx(), c, first.revision, 'new build');
    const loaded = (await svc.currentCampaign(deps))!;
    expect(loaded.campaign.mediaReports.find((r) => r.fileName === 'cam07.mp4')!.regionDhash).toHaveLength(336);
    expect(campaignDigest(loaded.campaign)).toBe(loaded.digest);
  });

  it('a report that changes the decoded frames of a stored file is refused and frees the revision', async () => {
    const deps = { kv: new MemKv(), jira: new FakeJira(), graph: new FakeGraph() };
    const c = loadSample(bundle).campaign;
    const first = await svc.saveCampaign(deps, ctx(), c, null, 'load');
    const tampered = { ...c, label: 'x', mediaReports: c.mediaReports.map((r, i) => (i === 0 ? { ...r, frameHashes: r.frameHashes.map((h, j) => (j === 0 ? '0'.repeat(16) : h)) } : r)) };
    await expect(svc.saveCampaign(deps, ctx(), tampered, first.revision, 'bad')).rejects.toThrow(/conflicts with the stored one/);
    await expect(svc.saveCampaign(deps, ctx(), { ...c, label: 'y' }, first.revision, 'retry')).resolves.toMatchObject({ revision: 2 });
  });
});

describe('Release clearance field', () => {
  it('writes one value per linked work item from the saved revision', async () => {
    const { deps } = await setup();
    const r = await svc.syncClearance(deps, ctx());
    expect(r.updated).toEqual(expect.arrayContaining([{ key: 'LIV-1', value: 'Hold' }, { key: 'LIV-2', value: 'Clear' }]));
    expect((deps.jira as FakeJira).clearance).toEqual(expect.arrayContaining([{ issueId: '1001', value: 'Hold' }, { issueId: '1002', value: 'Clear' }]));
    expect(r.fieldId).toBe('customfield_10100');
  });

  it('skips work items the user cannot see and reports a missing field as an error', async () => {
    const { deps } = await setup();
    await svc.setMapping(deps, 'sample-livery-reveal', { issueKey: 'LIV-500', deliveryId: 'bts', source: 'manual' });
    const r = await svc.syncClearance(deps, ctx());
    expect(r.skipped).toEqual([{ key: 'LIV-500', why: 'not visible to you' }]);
    (deps.jira as FakeJira).clearanceMissing = true;
    await expect(svc.syncClearance(deps, ctx())).rejects.toThrow(/forge install --upgrade/);
  });
});

it('fails closed when a reverse binding exists but its mapping record is incomplete', async () => {
  const { deps } = await setup();
  await deps.kv.delete('mappings:sample-livery-reveal');
  expect((await svc.gateCheck(deps, ctx(), 'LIV-1')).allow).toBe(false);
  expect((await svc.gateCheck(deps, ctx(), 'LIV-9')).allow).toBe(true);
});
