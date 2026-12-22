/** Trust boundary and release gate: what the server accepts on save and what it decides from. Contract only. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as svc from '../../backend/service.ts';
import * as rovo from '../../backend/rovo.ts';
import { EMPTY_FINDINGS_DIGEST, HASH_BOUND_NOTE, analyzeCampaign, approve, campaignDigest, linkDelivery, loadSample, pictureDigest, setAsOf, type Campaign, type SampleBundle } from '../../packages/engine/src/index.ts';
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

describe('approvals are bound to the signed-in account at save', () => {
  const WHEN = '2026-12-19T09:00:00Z';
  /** Racing saved without its bundled bumper approval, ready for a reviewer to approve the bumper. */
  async function ready() {
    const d = deps();
    const c = racing();
    const base = { ...c, approvals: c.approvals.filter((a) => a.deliveryId !== 'bumper') };
    const s = await svc.saveReviewedCampaign(d, ctx(), base, null, 'load sample');
    return { d, base, s };
  }
  const fresh = (c: Campaign) => c.approvals.at(-1)!;
  const withSubject = (c: Campaign, subject: object) => ({ ...c, approvals: c.approvals.map((a) => (a === fresh(c) ? { ...a, subject } : a)) });

  it('stamps a new approval with the signed-in account and returns exactly what was stored', async () => {
    const { d, base, s } = await ready();
    const proposed = approve(base, 'bumper', { name: 'Typed Name' }, 'picture', WHEN);
    const r = await svc.saveReviewedCampaign(d, ctx('acc-reviewer'), proposed, s.revision, 'Approve bumper');
    const stored = (await svc.loadCampaign(d, ID))!.campaign;
    expect(fresh(stored).reviewer).toEqual({ name: 'Typed Name', accountId: 'acc-reviewer' });
    expect(r.approvals).toEqual(stored.approvals);
    expect(campaignDigest({ ...proposed, approvals: r.approvals! })).toBe(r.digest);
    expect((await svc.gateCheck(d, at('2026-12-20T12:25:00Z'), 'LIV-2')).allow).toBe(true);
  });

  it('refuses an approval recorded in another account', async () => {
    const { d, base, s } = await ready();
    const proposed = approve(base, 'bumper', { name: 'Marco Bellini', accountId: 'acc-marco' }, 'picture', WHEN);
    await expect(svc.saveReviewedCampaign(d, ctx('acc-intruder'), proposed, s.revision, 'save')).rejects.toThrow(/approvals\[\d+\]\.reviewer\.accountId must be your own account/);
  });

  it('refuses an approval whose subject is incomplete or differs from what the server computes', async () => {
    const { d, base, s } = await ready();
    const proposed = approve(base, 'bumper', { name: 'R' }, 'picture', WHEN);
    const { editKey, pictureDigest } = fresh(proposed).subject;
    await expect(svc.saveReviewedCampaign(d, ctx(), withSubject(proposed, { editKey, pictureDigest }), s.revision, 'save')).rejects.toThrow(/subject\.artifactSha256/);
    await expect(svc.saveReviewedCampaign(d, ctx(), withSubject(proposed, { ...fresh(proposed).subject, findingsDigest: EMPTY_FINDINGS_DIGEST.replace(/^./, 'f') }), s.revision, 'save')).rejects.toThrow(/subject\.findingsDigest does not match/);
    await expect(svc.saveReviewedCampaign(d, ctx(), withSubject(proposed, { ...fresh(proposed).subject, publishAt: '2026-12-20T18:55:00+05:30' }), s.revision, 'save')).rejects.toThrow(/subject\.publishAt/);
  });

  it('refuses a new approval for a delivery that cannot be approved', async () => {
    const { d, base, s } = await ready();
    const a = analyzeCampaign(base).deliveries.find((x) => x.delivery.id === 'launch')!;
    const edit = base.edits.find((e) => `${e.id}@${e.revision}` === a.editKey)!;
    const forged = { id: 'forged-launch', deliveryId: 'launch', scope: 'picture' as const, decision: 'approved' as const, at: WHEN, reviewer: { name: 'R' },
      subject: { editKey: a.editKey, pictureDigest: pictureDigest(edit), artifactSha256: a.delivery.render!.artifactSha256, publishAt: a.delivery.publishAt, findingsDigest: a.findingsDigest } };
    await expect(svc.saveReviewedCampaign(d, ctx(), { ...base, approvals: [...base.approvals, forged] }, s.revision, 'save')).rejects.toThrow(/Cannot approve Launch film: Hold/);
    const noRender = { ...base, deliveries: base.deliveries.map(({ render: _r, ...x }) => (x.id === 'bumper' ? x : { ...x, render: _r! })) };
    const s2 = await svc.saveReviewedCampaign(d, ctx(), noRender, s.revision, 'detach');
    const bumper = analyzeCampaign(noRender).deliveries.find((x) => x.delivery.id === 'bumper')!;
    const bumperEdit = noRender.edits.find((e) => `${e.id}@${e.revision}` === bumper.editKey)!;
    const unrendered = { ...forged, id: 'forged-bumper', deliveryId: 'bumper', subject: { editKey: bumper.editKey, pictureDigest: pictureDigest(bumperEdit), artifactSha256: 'a'.repeat(64), publishAt: bumper.delivery.publishAt, findingsDigest: bumper.findingsDigest } };
    await expect(svc.saveReviewedCampaign(d, ctx(), { ...noRender, approvals: [...noRender.approvals, unrendered] }, s2.revision, 'save')).rejects.toThrow(/Cannot approve Sponsor bumper: No render attached/);
  });

  it('keeps or removes a recorded approval but never lets it be edited', async () => {
    const { d, base, s } = await ready();
    const r = await svc.saveReviewedCampaign(d, ctx('acc-reviewer'), approve(base, 'bumper', { name: 'R' }, 'picture', WHEN), s.revision, 'approve');
    const stored = (await svc.loadCampaign(d, ID))!.campaign;
    const edited = { ...stored, approvals: stored.approvals.map((a) => (a.deliveryId === 'bumper' ? { ...a, reviewer: { ...a.reviewer, name: 'Someone else' } } : a)) };
    await expect(svc.saveReviewedCampaign(d, ctx('acc-reviewer'), edited, r.revision, 'save')).rejects.toThrow(/can be kept or removed, not edited/);
    const sample = { ...stored, approvals: stored.approvals.map((a) => (a.deliveryId === 'launch' ? { ...a, at: '2026-12-19T00:00:00Z' } : a)) };
    await expect(svc.saveReviewedCampaign(d, ctx(), sample, r.revision, 'save')).rejects.toThrow(/not edited/);
    // A client that never adopted the stamped record resubmits it without the account: the stored record is kept.
    const unstamped = { ...stored, label: 'Renamed', approvals: stored.approvals.map(({ reviewer: { accountId: _a, ...who }, ...a }) => ({ ...a, reviewer: who })) };
    const kept = await svc.saveReviewedCampaign(d, ctx(), unstamped, r.revision, 'rename');
    expect(fresh((await svc.loadCampaign(d, ID))!.campaign).reviewer.accountId).toBe('acc-reviewer');
    const removed = { ...stored, label: 'Renamed', approvals: stored.approvals.filter((a) => a.deliveryId !== 'bumper') };
    await expect(svc.saveReviewedCampaign(d, ctx(), removed, kept.revision, 'revoke')).resolves.toMatchObject({ revision: kept.revision + 1 });
  });

  it('accepts bundled approvals only on the first save of a sample campaign', async () => {
    const d = deps();
    const c = { ...racing(), id: 'real-project', synthetic: false };
    await expect(svc.saveReviewedCampaign(d, ctx(), c, null, 'import')).rejects.toThrow(/approvals\[0\]/);
    await expect(svc.saveReviewedCampaign(d, ctx(), { ...c, approvals: [] }, null, 'import')).resolves.toMatchObject({ revision: 1 });
  });

  it('checks a new approval against real time, not the simulated clock', async () => {
    const { d, base, s } = await ready();
    const simulated = setAsOf(base, AFTER_LIFT);
    const proposed = approve(simulated, 'bumper', { name: 'R' }, 'picture', WHEN);
    // The bumper has no findings either way, so the simulated approval binds the same subject.
    await expect(svc.saveReviewedCampaign(d, ctx(), proposed, s.revision, 'approve')).resolves.toMatchObject({ revision: s.revision + 1 });
  });
});

describe('self-declared render evidence is labelled as such', () => {
  it('the validator and the evidence export say when a render is only hash-bound', async () => {
    const c = racing();
    const sha = c.deliveries.find((x) => x.id === 'bumper')!.render!.artifactSha256;
    // Approved by a recorded account, so the only thing left to say about the bumper is how its render was checked.
    const approvals = c.approvals.map((a) => ({ ...a, reviewer: { ...a.reviewer, accountId: 'acc-reviewer' } }));
    const { d, target } = await saved({ ...c, approvals, mediaReports: c.mediaReports.filter((r) => r.sha256 !== sha) });
    const g = await svc.gateCheck(d, at('2026-12-20T12:25:00Z'), 'LIV-2');
    expect(g.allow).toBe(true);
    expect(g.message).toBe(`Sponsor bumper: Clear (${HASH_BOUND_NOTE})`);
    const { markdown } = await svc.evidence(d, ctx(), target);
    expect(markdown).toContain('- Render check: Hash-bound render. Byte-identical to a known render of this exact timeline. Pixels were not decoded, so content is trusted from the manifest.');
  });
});

describe('bounded analysis work and a fixed sample flag', () => {
  it('refuses a campaign whose restriction checks or render comparisons would outrun one invocation', () => {
    const c = racing();
    const many = { ...c, restrictions: Array.from({ length: 1000 }, (_, i) => ({ ...c.restrictions[0]!, id: `r${i}` })), deliveries: Array.from({ length: 100 }, (_, i) => ({ ...c.deliveries[0]!, id: `d${i}` })), approvals: [] };
    expect(() => svc.validateCampaign(many)).toThrow(/restrictions × timeline placements .* limit is 60000/);
    const long = { ...c, edits: c.edits.map((e) => ({ ...e, duration: 200_000 })), deliveries: Array.from({ length: 6 }, (_, i) => ({ ...c.deliveries[0]!, id: `d${i}` })), approvals: [] };
    expect(() => svc.validateCampaign(long)).toThrow(/deliveries cover .* frames; the limit is 1000000/);
  });

  it('refuses a save that changes whether the campaign is sample data', async () => {
    const d = deps();
    const s = await svc.saveReviewedCampaign(d, ctx(), racing(), null, 'load sample');
    await expect(svc.saveReviewedCampaign(d, ctx(), { ...racing(), synthetic: false }, s.revision, 'save')).rejects.toThrow(/campaign\.synthetic cannot change/);
  });
});
