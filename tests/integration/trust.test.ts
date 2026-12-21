/** Trust boundary and release gate: what the server accepts on save and what it decides from. Contract only. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as svc from '../../backend/service.ts';
import * as rovo from '../../backend/rovo.ts';
import { linkDelivery, loadSample, setAsOf, type Campaign, type SampleBundle } from '../../packages/engine/src/index.ts';
import { FakeGraph, FakeJira, MemKv, ctx } from './fakes.ts';
import { UserError } from '../../backend/ports.ts';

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

describe('validateCampaign at the trust boundary', () => {
  const bad = (f: (c: Campaign) => unknown, message: RegExp) => {
    let thrown: unknown;
    try { svc.validateCampaign(f(racing())); } catch (e) { thrown = e; }
    expect(thrown).toBeInstanceOf(UserError);
    expect((thrown as Error).message).toMatch(message);
  };

  it('saves both bundled samples on first save', async () => {
    for (const name of ['racing', 'documentary']) {
      const d = deps();
      const c = loadSample(read(name)).campaign;
      await expect(svc.saveReviewedCampaign(d, ctx(), c, null, 'load sample')).resolves.toMatchObject({ revision: 1 });
    }
  });

  it('refuses a negative, non-finite or missing cost', () => {
    bad((c) => ({ ...c, costModel: { ...c.costModel, slip: -1 } }), /costModel\.slip/);
    bad((c) => ({ ...c, costModel: { ...c.costModel, substitute: Number.POSITIVE_INFINITY } }), /costModel\.substitute/);
    bad((c) => ({ ...c, costModel: { ...c.costModel, reExport: Number.NaN } }), /costModel\.reExport/);
    bad((c) => ({ ...c, costModel: { ...c.costModel, maxSlipFrames: 2.5 } }), /costModel\.maxSlipFrames/);
    bad((c) => { const { trim: _t, ...rest } = c.costModel; return { ...c, costModel: rest }; }, /costModel\.trim/);
  });

  it('a negative cost would otherwise produce a false "optimal" plan', async () => {
    const d = deps();
    const c = racing();
    await expect(svc.saveReviewedCampaign(d, ctx(), { ...c, costModel: { ...c.costModel, sharedEdit: -100 } }, null, 'load')).rejects.toThrow(/costModel\.sharedEdit/);
    const s = await svc.saveReviewedCampaign(d, ctx(), c, null, 'load');
    await expect(svc.previewIncident(d, ctx(), { campaignId: ID, expectedRevision: s.revision }, { costs: { slip: -5 } })).rejects.toThrow(/costs\.slip/);
  });

  it('refuses spans that are not safe integers or do not run forward', () => {
    const r0 = (c: Campaign, span: unknown) => ({ ...c, restrictions: c.restrictions.map((r, i) => (i === 0 ? { ...r, span } : r)) });
    bad((c) => r0(c, { start: 252, end: 240 }), /restrictions\[0\]\.span/);
    bad((c) => r0(c, { start: 240, end: 240 }), /restrictions\[0\]\.span.*start < end/);
    bad((c) => r0(c, { start: 240.5, end: 252 }), /restrictions\[0\]\.span\.start/);
    const p0 = (c: Campaign, parentSpan: unknown) => ({ ...c, edits: c.edits.map((e, i) => (i === 0 ? { ...e, placements: e.placements.map((p, j) => (j === 0 ? { ...p, parentSpan } : p)) } : e)) });
    bad((c) => p0(c, { start: 0, end: 2 ** 60 }), /edits\[0\]\.placements\[0\]\.parentSpan\.end/);
    bad((c) => p0(c, { start: 10, end: 5 }), /edits\[0\]\.placements\[0\]\.parentSpan/);
  });

  it('refuses duplicate delivery ids, including a pending delivery with a saved id', () => {
    bad((c) => ({ ...c, deliveries: [...c.deliveries, c.deliveries[0]!] }), /deliveries\[4\]\.id "launch" is used by more than one delivery/);
    bad((c) => ({ ...c, pendingDeliveries: [{ ...c.pendingDeliveries![0]!, id: 'launch' }] }), /pendingDeliveries\[0\]\.id/);
  });

  it('refuses instants that do not parse, naming the field', () => {
    bad((c) => ({ ...c, deliveries: c.deliveries.map((x, i) => (i === 1 ? { ...x, publishAt: 'tomorrow' } : x)) }), /deliveries\[1\]\.publishAt/);
    bad((c) => ({ ...c, restrictions: c.restrictions.map((r) => ({ ...r, before: '2026-12-20 18:00' })) }), /restrictions\[0\]\.before/);
    bad((c) => ({ ...c, asOf: '2026-02-30T10:00:00Z' }), /campaign\.asOf/);
    bad((c) => ({ ...c, deliveries: c.deliveries.map((x, i) => (i === 0 ? { ...x, zone: 'Mars/Olympus' } : x)) }), /deliveries\[0\]\.zone/);
  });

  it('bounds the work one save can cause', () => {
    const e0 = (c: Campaign, f: (e: Campaign['edits'][number]) => object) => ({ ...c, edits: c.edits.map((e, i) => (i === 0 ? f(e) : e)) });
    bad((c) => e0(c, (e) => ({ ...e, placements: Array.from({ length: 5001 }, () => e.placements[0]) })), /edits\[0\]\.placements has 5001 entries; the limit is 5000/);
    bad((c) => e0(c, (e) => ({ ...e, duration: 10_000_000 })), /edits\[0\]\.duration/);
    bad((c) => ({ ...c, approvals: Array.from({ length: 2001 }, (_, i) => ({ ...c.approvals[0]!, id: `a${i}` })) }), /approvals has 2001 entries/);
    bad((c) => ({ ...c, manifests: Array.from({ length: 2001 }, () => c.manifests[0]!) }), /manifests has 2001 entries/);
    bad((c) => ({ ...c, mediaReports: Array.from({ length: 501 }, () => c.mediaReports[0]!) }), /mediaReports has 501 entries/);
    bad((c) => ({ ...c, mediaReports: c.mediaReports.map((r, i) => (i === 0 ? { ...r, frameHashes: new Array(216_001).fill('0'.repeat(16)) } : r)) }), /mediaReports\[0\]\.frameHashes has 216001 entries/);
    bad((c) => ({ ...c, mediaReports: c.mediaReports.map((r, i) => (i === 0 ? { ...r, dhash: new Array(216_001).fill('0'.repeat(16)) } : r)) }), /mediaReports\[0\]\.dhash/);
  });

  it('refuses malformed approvals and turns engine errors into a readable refusal', () => {
    bad((c) => ({ ...c, approvals: [{ ...c.approvals[0]!, scope: 'everything' }] }), /approvals\[0\]\.scope/);
    bad((c) => ({ ...c, approvals: [c.approvals[0]!, c.approvals[0]!] }), /approvals\[1\]\.id/);
    bad((c) => ({ ...c, approvals: [{ ...c.approvals[0]!, reviewer: { name: 'x'.repeat(600) } }] }), /approvals\[0\]\.reviewer\.name/);
    bad((c) => ({ ...c, edits: c.edits.map((e, i) => (i === 0 ? { ...e, placements: e.placements.map((p) => ({ ...p, mapping: { kind: 'linear', s0: { num: 0, den: 1 }, r: { num: 1, den: 0 } } })) } : e)) }), /edits\[0\]\.placements\[0\]\.mapping\.r/);
  });
});

describe('the validator finds the campaign through the work item, not the last save', () => {
  const linked = (id: string, key: string) => linkDelivery({ ...racing(), id }, 'launch', key, 'manual');
  /** A campaign whose launch is linked to `key`, saved and then re-saved through the reviewed save path. */
  async function bound(d: svc.Deps, id: string, key: string) {
    const first = await svc.saveCampaign(d, ctx(), linked(id, key), null, 'import');
    return svc.saveReviewedCampaign(d, ctx(), { ...linked(id, key), label: 'Reviewed' }, first.revision, 'save');
  }

  it('a saved Jira link binds the work item to its campaign, so a later save elsewhere cannot redirect the gate', async () => {
    const d = deps();
    await bound(d, 'campaign-a', 'LIV-7');
    expect(await d.kv.get('mapped-campaign:LIV-7')).toBe('campaign-a');
    await svc.saveReviewedCampaign(d, ctx(), { ...racing(), id: 'campaign-b' }, null, 'load');
    expect(await d.kv.get('campaign:current')).toBe('campaign-b');
    const g = await svc.gateCheck(d, at('2026-12-20T11:00:00Z'), 'LIV-7');
    expect(g.allow).toBe(false);
    expect(g.campaignId).toBe('campaign-a');
  });

  it('refuses to save a link to a work item that belongs to another campaign, and commits nothing', async () => {
    const d = deps();
    await bound(d, 'campaign-a', 'LIV-7');
    const first = await svc.saveCampaign(d, ctx(), linked('campaign-b', 'LIV-7'), null, 'import');
    await expect(svc.saveReviewedCampaign(d, ctx(), { ...linked('campaign-b', 'LIV-7'), label: 'x' }, first.revision, 'save')).rejects.toThrow(/already belongs to another campaign/);
    expect((await svc.loadCampaign(d, 'campaign-b'))!.revision).toBe(first.revision);
    expect(await d.kv.get('mapped-campaign:LIV-7')).toBe('campaign-a');
  });

  it('lets an unrelated unmapped work item through whatever was saved last', async () => {
    const d = deps();
    await bound(d, 'campaign-a', 'LIV-7');
    await svc.saveReviewedCampaign(d, ctx(), { ...racing(), id: 'campaign-b' }, null, 'load');
    expect((await svc.gateCheck(d, at('2026-12-20T11:00:00Z'), 'LIV-77')).allow).toBe(true);
  });

  it('refuses a work item the system knows is mapped when its campaign cannot be loaded', async () => {
    const d = deps();
    await d.kv.set('mapped-campaign:LIV-8', 'campaign-gone');
    await expect(svc.gateCheck(d, at('2026-12-20T11:00:00Z'), 'LIV-8')).rejects.toThrow(/cannot be loaded/);
  });

  it('still checks a link saved before reverse bindings existed, when it is in the current campaign', async () => {
    const d = deps();
    await svc.saveCampaign(d, ctx(), linked('legacy', 'LIV-9'), null, 'import');
    expect(await d.kv.get('mapped-campaign:LIV-9')).toBeUndefined();
    expect((await svc.gateCheck(d, at('2026-12-20T11:00:00Z'), 'LIV-9')).allow).toBe(false);
  });
});
