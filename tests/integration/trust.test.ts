/** Trust boundary and release gate: what the server accepts on save and what it decides from. Contract only. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as svc from '../../backend/service.ts';
import * as rovo from '../../backend/rovo.ts';
import { loadSample, setAsOf, type Campaign, type SampleBundle } from '../../packages/engine/src/index.ts';
import { FakeGraph, FakeJira, MemKv, ctx } from './fakes.ts';

const read = (name: string) => JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'static', 'workbench', 'public', 'samples', `${name}.json`), 'utf8')) as SampleBundle;
const racing = () => loadSample(read('racing')).campaign;
const ID = 'sample-livery-reveal';
const AFTER_LIFT = '2026-12-20T13:30:00Z';
const at = (now: string, accountId = 'acc-1') => ({ ...ctx(accountId), now: () => now });
const deps = () => ({ kv: new MemKv(), jira: new FakeJira(), graph: new FakeGraph() });

async function saved(c: Campaign) {
  const d = deps();
  const s = await svc.saveCampaign(d, ctx(), c, null, 'load sample');
  await svc.setMapping(d, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' });
  await svc.setMapping(d, ID, { issueKey: 'LIV-2', deliveryId: 'bumper', source: 'manual' });
  return { d, s, target: { campaignId: ID, expectedRevision: s.revision, digest: s.digest } };
}

describe('a saved simulation clock never drives an authoritative decision', () => {
  it('the workflow validator refuses the held launch when the saved clock is after the embargo lift', async () => {
    const { d } = await saved(setAsOf(racing(), AFTER_LIFT));
    const g = await svc.gateCheck(d, at('2026-12-20T11:00:00Z'), 'LIV-1');
    expect(g.allow).toBe(false);
    expect(g.lines[0]!.clearance).toBe('Hold');
  });

  it('the validator still refuses with every render and approval removed', async () => {
    const c = racing();
    const bare = { ...c, approvals: [], deliveries: c.deliveries.map(({ render: _r, ...x }) => x) };
    const { d } = await saved(setAsOf(bare, AFTER_LIFT));
    expect((await svc.gateCheck(d, at('2026-12-20T11:00:00Z'), 'LIV-1')).allow).toBe(false);
    expect((await svc.gateCheck(d, at('2026-12-20T12:25:00Z'), 'LIV-2')).allow).toBe(false);
  });

  it('Release clearance never writes Published or Clear from a simulation', async () => {
    const plain = await saved(racing());
    const simulated = await saved(setAsOf(racing(), AFTER_LIFT));
    const a = await svc.syncClearance(plain.d, ctx(), { campaignId: ID, revision: plain.s.revision, digest: plain.s.digest });
    const b = await svc.syncClearance(simulated.d, ctx(), { campaignId: ID, revision: simulated.s.revision, digest: simulated.s.digest });
    expect(b.updated).toEqual(a.updated);
    expect(b.updated).toContainEqual({ key: 'LIV-1', value: 'Hold' });
    expect((simulated.d.jira as FakeJira).clearance.map((x) => x.value)).not.toContain('Published');
  });

  it('the Jira dry run proposes the same work with or without a saved clock', async () => {
    const plain = await saved(racing());
    const simulated = await saved(setAsOf(racing(), AFTER_LIFT));
    const a = await svc.previewIncident(plain.d, ctx(), plain.target);
    const b = await svc.previewIncident(simulated.d, ctx(), simulated.target);
    expect(a.proposal.issues.length).toBeGreaterThan(0);
    expect(b.proposal).toEqual(a.proposal);
    expect(b.plan).toEqual(a.plan);
  });

  it('Rovo answers say when the saved revision carries a simulated clock', () => {
    const c = setAsOf(racing(), AFTER_LIFT);
    for (const answer of [rovo.explainDelivery(c, 3, 'launch'), rovo.traceExposure(c, 3), rovo.listPendingEvidence(c, 3), rovo.previewRepair(c, 3)]) {
      expect(answer.simulatedClock).toBe(AFTER_LIFT);
      expect(answer.clockNote).toMatch(/simulated publication clock .* not real time/i);
      expect(answer.clockNote).toMatch(/release gate.*ignore/i);
    }
    const plain = rovo.explainDelivery(racing(), 3, 'launch');
    expect('simulatedClock' in plain).toBe(false);
    expect('clockNote' in plain).toBe(false);
  });
});
