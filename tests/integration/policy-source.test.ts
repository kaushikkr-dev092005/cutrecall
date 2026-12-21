/** Confluence-bound policy sources through the service, with a fake Confluence. Contract only. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as svc from '../../backend/service.ts';
import * as policy from '../../backend/policy.ts';
import { analyzeCampaign, bindPolicyEvidence, loadSample, releaseGate, withPolicyReview, type Campaign, type Restriction, type SampleBundle } from '../../packages/engine/src/index.ts';
import { FakeGraph, FakeJira, MemKv, ctx } from './fakes.ts';
import { FakeConfluence } from './fake-confluence.ts';

const bundle = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'static', 'workbench', 'public', 'samples', 'racing.json'), 'utf8')) as SampleBundle;

const SECRET_A = 'Internal negotiation note: the sponsor fee is 4.2 million.';
const SECRET_B = 'Board members only: the reveal venue is Hangar 9.';
const PASSAGE_A = 'Hold the new livery until 18:00 IST on 20 December.';
const PASSAGE_B = 'The sponsor board stays private until 21 December.';
const pageA = (passage = PASSAGE_A, extra = '') => `Livery policy\n\n${SECRET_A}\n\nRules\n${passage}${extra}\n\nContact legal with questions.`;
const pageB = () => `Sponsor policy\n\n${SECRET_B}\n\n${PASSAGE_B}\n\nEnd.`;

/** cam07 frames 280-299 reach only the bumper; embargo-7 reaches launch, short and (outside its window) bts. */
const sponsorBoard: Restriction = {
  id: 'sponsor-b', revision: 1, label: 'Sponsor board', asset: { id: 'cam07', revision: 1 }, span: { start: 280, end: 300 },
  before: '2026-12-21T18:00:00+05:30', reason: 'Sponsor board (sample)', authority: 'Sponsor brand team (fictional)',
};

async function setup(opts: { second?: boolean } = {}) {
  const confluence = new FakeConfluence();
  confluence.publish('101', 'Livery policy', pageA());
  confluence.publish('202', 'Sponsor policy', pageB());
  const deps = { kv: new MemKv(), jira: new FakeJira(), graph: new FakeGraph(), confluence };
  const base = loadSample(bundle).campaign;
  const c: Campaign = opts.second ? { ...base, restrictions: [...base.restrictions, sponsorBoard] } : base;
  await svc.saveCampaign(deps, ctx(), c, null, 'load sample');
  return deps;
}

type Deps = Awaited<ReturnType<typeof setup>>;

/** Bind through the service, apply what the producer confirmed, and save, as the workbench does. */
async function bindAndSave(deps: Deps, restrictionId: string, pageId: string, passage: string) {
  const cur = (await svc.currentCampaign(deps))!;
  const target = { campaignId: cur.campaign.id, expectedRevision: cur.revision, digest: cur.digest };
  const proposal = await policy.bindPolicySource(deps, ctx(), target, { restrictionId, pageId, passage });
  if (proposal.state !== 'proposed') throw new Error(`unexpected ${proposal.state}`);
  const next = bindPolicyEvidence(cur.campaign, restrictionId, proposal.evidence, {}, 'Priya Nair');
  const saved = await svc.saveReviewedCampaign(deps, ctx(), next, cur.revision, `policy.bind ${restrictionId}`);
  return { campaignId: cur.campaign.id, expectedRevision: saved.revision, digest: saved.digest };
}

describe('binding a policy passage', () => {
  it('re-reads the page as the user and proposes page ID, version, passage and link without changing the campaign', async () => {
    const deps = await setup();
    const target = { campaignId: bundle.id, expectedRevision: 1 };
    const out = await policy.bindPolicySource(deps, ctx(), target, { restrictionId: 'embargo-7', pageId: '101', passage: '  Hold the new livery\u00a0until 18:00 IST on 20 December. ' });
    expect(out.state).toBe('proposed');
    if (out.state !== 'proposed') return;
    expect(out.evidence).toEqual({ kind: 'confluence', ref: '101', revision: '1', excerpt: PASSAGE_A, link: 'https://example.atlassian.net/wiki/spaces/LEG/pages/101' });
    // The structured rule is the current one, for the producer to confirm or edit. Nothing is derived from page text.
    expect(out.rule).toMatchObject({ before: '2026-12-20T18:00:00+05:30', span: { start: 240, end: 252 }, revision: 1 });
    expect((await svc.currentCampaign(deps))!.revision).toBe(1);
    expect((await svc.auditTrail(deps, bundle.id)).at(-1)).toMatchObject({ action: 'policy.bind', subject: 'embargo-7: page 101 v1 proposed' });
  });

  it('accepts a pasted page link as the page ID', async () => {
    const deps = await setup();
    const out = await policy.bindPolicySource(deps, ctx(), { campaignId: bundle.id, expectedRevision: 1 }, { restrictionId: 'embargo-7', pageId: 'https://example.atlassian.net/wiki/spaces/LEG/pages/101/Livery+policy', passage: PASSAGE_A });
    expect(out.state === 'proposed' && out.evidence.ref).toBe('101');
  });

  it('refuses a passage that is not on the current page, is ambiguous or too short', async () => {
    const deps = await setup();
    const target = { campaignId: bundle.id, expectedRevision: 1 };
    await expect(policy.bindPolicySource(deps, ctx(), target, { restrictionId: 'embargo-7', pageId: '101', passage: 'Hold the new livery until 20:00 IST on 20 December.' })).rejects.toThrow(/not on the current version/);
    deps.confluence.publish('101', 'Livery policy', pageA(PASSAGE_A, ` ${PASSAGE_A}`));
    await expect(policy.bindPolicySource(deps, ctx(), target, { restrictionId: 'embargo-7', pageId: '101', passage: PASSAGE_A })).rejects.toThrow(/appears 2 times/);
    await expect(policy.bindPolicySource(deps, ctx(), target, { restrictionId: 'embargo-7', pageId: '101', passage: 'Hold' })).rejects.toThrow(/12 to 2000 characters/);
    await expect(policy.bindPolicySource(deps, ctx(), target, { restrictionId: 'nope', pageId: '101', passage: PASSAGE_A })).rejects.toThrow(/restriction/);
    await expect(policy.bindPolicySource(deps, ctx(), target, { restrictionId: 'embargo-7', pageId: 'abc', passage: PASSAGE_A })).rejects.toThrow(/page ID/);
    await expect(policy.bindPolicySource(deps, ctx(), { ...target, expectedRevision: 2 }, { restrictionId: 'embargo-7', pageId: '101', passage: PASSAGE_A })).rejects.toThrow(/revision changed/);
  });

  it('reports not connected and not accessible as labelled states, with no page text', async () => {
    const deps = await setup();
    const target = { campaignId: bundle.id, expectedRevision: 1 };
    deps.confluence.denied.add('101');
    const denied = await policy.bindPolicySource(deps, ctx(), target, { restrictionId: 'embargo-7', pageId: '101', passage: PASSAGE_A });
    expect(denied.state).toBe('not-accessible');
    expect(JSON.stringify(denied)).not.toMatch(/sponsor fee|Livery policy/);
    deps.confluence.connected = false;
    expect((await policy.bindPolicySource(deps, ctx(), target, { restrictionId: 'embargo-7', pageId: '101', passage: PASSAGE_A })).state).toBe('not-connected');
    const { confluence: _c, ...jiraOnly } = deps;
    expect((await policy.bindPolicySource(jiraOnly, ctx(), target, { restrictionId: 'embargo-7', pageId: '101', passage: PASSAGE_A })).state).toBe('not-connected');
  });
});

describe('checking bound policy sources', () => {
  it('a new page version with the passage intact yields a review diff of its surroundings', async () => {
    const deps = await setup();
    const target = await bindAndSave(deps, 'embargo-7', '101', PASSAGE_A);
    deps.confluence.publish('101', 'Livery policy', pageA(PASSAGE_A, ' Also hold the pit board.'), '2026-12-20T08:00:00Z');
    const out = await policy.checkPolicySources(deps, ctx(), target);
    expect(out.connection).toBe('connected');
    const row = out.rows.find((r) => r.restrictionId === 'embargo-7')!;
    expect(row).toMatchObject({ state: 'version-changed', boundVersion: 1, currentVersion: 2, lastModified: '2026-12-20T08:00:00Z' });
    expect(row.diff!.passageFound).toBe(true);
    expect(row.diff!.before).toContain(PASSAGE_A);
    expect(row.diff!.after).toContain('Also hold the pit board.');
    expect(deps.confluence.calls).toContainEqual({ id: '101', version: 1 });
  });

  it('a changed lift time flags only the dependent deliveries and never rewrites the rule', async () => {
    const deps = await setup({ second: true });
    await bindAndSave(deps, 'embargo-7', '101', PASSAGE_A);
    const target = await bindAndSave(deps, 'sponsor-b', '202', PASSAGE_B);
    const before = (await svc.currentCampaign(deps))!;
    // Legal moves the lift time on page A only.
    deps.confluence.publish('101', 'Livery policy', pageA('Hold the new livery until 20:00 IST on 20 December.'));
    const out = await policy.checkPolicySources(deps, ctx(), target);
    expect(Object.fromEntries(out.rows.map((r) => [r.restrictionId, r.state]))).toEqual({ 'embargo-7': 'passage-missing', 'sponsor-b': 'current' });
    const diff = out.rows.find((r) => r.restrictionId === 'embargo-7')!.diff!;
    expect(diff.before).toContain('18:00 IST');
    expect(diff.after).toContain('20:00 IST');
    expect(out.dependents.map((d) => d.deliveryId).sort()).toEqual(['bts', 'launch', 'short']);
    expect(out.dependents.flatMap((d) => d.restrictions.map((r) => r.restrictionId))).not.toContain('sponsor-b');
    // Nothing was replaced: same revision, same digest, same lift time.
    const after = (await svc.currentCampaign(deps))!;
    expect([after.revision, after.digest]).toEqual([before.revision, before.digest]);
    expect(after.campaign.restrictions.find((r) => r.id === 'embargo-7')!.before).toBe('2026-12-20T18:00:00+05:30');
    // The gate hook sees the same dependents from the stored, text-free review record.
    const review = await policy.policyReviewFor(deps, after, { now: ctx().now() });
    expect(review.dependents.map((d) => d.deliveryId).sort()).toEqual(['bts', 'launch', 'short']);
    expect(review.states).toEqual({ 'embargo-7': 'passage-missing', 'sponsor-b': 'current' });
    // The producer confirms the new rule against the new version; review clears without another check.
    const cur = (await svc.currentCampaign(deps))!;
    const proposal = await policy.bindPolicySource(deps, ctx(), { campaignId: cur.campaign.id, expectedRevision: cur.revision }, { restrictionId: 'embargo-7', pageId: '101', passage: 'Hold the new livery until 20:00 IST on 20 December.' });
    if (proposal.state !== 'proposed') throw new Error('expected a proposal');
    const next = bindPolicyEvidence(cur.campaign, 'embargo-7', proposal.evidence, { before: '2026-12-20T20:00:00+05:30' }, 'Priya Nair');
    await svc.saveReviewedCampaign(deps, ctx(), next, cur.revision, 'policy.bind embargo-7');
    const cleared = await policy.policyReviewFor(deps, (await svc.currentCampaign(deps))!, { now: ctx().now() });
    expect(cleared.dependents).toEqual([]);
  });

  it('lost access prompts review without page text in the response or in anything stored', async () => {
    const deps = await setup();
    const target = await bindAndSave(deps, 'embargo-7', '101', PASSAGE_A);
    const snapshot = new Map([...deps.kv.map].map(([k, v]) => [k, JSON.stringify(v)]));
    deps.confluence.denied.add('101');
    const out = await policy.checkPolicySources(deps, ctx(), target);
    expect(out.rows).toEqual([{ restrictionId: 'embargo-7', label: 'Livery reveal embargo', pageId: '101', boundVersion: 1, state: 'not-accessible' }]);
    expect(out.dependents.map((d) => d.deliveryId).sort()).toEqual(['bts', 'launch', 'short']);
    const leaks = [SECRET_A, PASSAGE_A, 'Livery policy', 'Contact legal'];
    const response = JSON.stringify(out);
    for (const t of leaks) expect(response).not.toContain(t);
    const changed = [...deps.kv.map].filter(([k, v]) => snapshot.get(k) !== JSON.stringify(v));
    expect(changed.map(([k]) => k.split(':')[0]).sort()).toEqual(['audit', 'audit', 'policycheck', 'policyreview']);
    for (const [, v] of changed) for (const t of leaks) expect(JSON.stringify(v)).not.toContain(t);
    // Nothing stored anywhere ever held page text beyond the confirmed passage in the campaign evidence.
    for (const [, v] of deps.kv.map) expect(JSON.stringify(v)).not.toContain(SECRET_A);
    expect((await policy.lastPolicyCheck(deps, ctx(), target))!.rows[0]).toEqual({ restrictionId: 'embargo-7', pageId: '101', boundVersion: 1, state: 'not-accessible' });
  });

  it('a viewer cannot read another viewer\'s stored check', async () => {
    const deps = await setup();
    const target = await bindAndSave(deps, 'embargo-7', '101', PASSAGE_A);
    await policy.checkPolicySources(deps, ctx('acc-1'), target);
    expect(await policy.lastPolicyCheck(deps, ctx('acc-1'), target)).toMatchObject({ rows: [{ state: 'current' }] });
    expect(await policy.lastPolicyCheck(deps, ctx('acc-2'), target)).toBeNull();
    const keys = [...deps.kv.map.keys()].filter((k) => k.startsWith('policycheck:'));
    expect(keys).toHaveLength(1);
    expect(keys[0]).not.toContain('acc-1');
  });

  it('without Confluence a bound source is unverified and its dependents stay flagged', async () => {
    const deps = await setup();
    const target = await bindAndSave(deps, 'embargo-7', '101', PASSAGE_A);
    deps.confluence.connected = false;
    const out = await policy.checkPolicySources(deps, ctx(), target);
    expect(out.connection).toBe('not-connected');
    expect(out.rows[0]).toMatchObject({ state: 'unverified' });
    expect(out.dependents.map((d) => d.deliveryId).sort()).toEqual(['bts', 'launch', 'short']);
  });

  it('a check older than the allowed age is not treated as current', async () => {
    const deps = await setup();
    const target = await bindAndSave(deps, 'embargo-7', '101', PASSAGE_A);
    await policy.checkPolicySources(deps, ctx(), target);
    const saved = (await svc.currentCampaign(deps))!;
    expect((await policy.policyReviewFor(deps, saved, { now: '2026-12-20T12:00:00Z' })).dependents).toEqual([]);
    const late = await policy.policyReviewFor(deps, saved, { now: '2026-12-22T10:00:01Z' });
    expect(late.states).toEqual({ 'embargo-7': 'not-checked' });
    expect(late.dependents.map((d) => d.deliveryId).sort()).toEqual(['bts', 'launch', 'short']);
  });
});

describe('the Jira-only sample', () => {
  it('behaves exactly as before with no Confluence binding and no Confluence port', async () => {
    const deps = await setup();
    const { confluence, ...jiraOnly } = deps;
    const saved = (await svc.currentCampaign(jiraOnly))!;
    const target = { campaignId: saved.campaign.id, expectedRevision: saved.revision, digest: saved.digest };
    const check = await policy.checkPolicySources(jiraOnly, ctx(), target);
    expect(check).toMatchObject({ connection: 'not-needed', rows: [], dependents: [] });
    const review = await policy.policyReviewFor(jiraOnly, saved, { now: ctx().now() });
    expect(review).toEqual({ dependents: [], states: {} });
    expect(confluence.calls).toEqual([]);
    // The analysis and the release gate are unchanged.
    const a = analyzeCampaign(saved.campaign);
    expect(a.deliveries.map((d) => [d.delivery.id, d.status])).toEqual([['launch', 'hold'], ['short', 'hold'], ['bumper', 'ready-under-checked-rules'], ['bts', 'ready-under-checked-rules']]);
    const c = { ...saved.campaign, deliveries: saved.campaign.deliveries.map((d) => d.id === 'bts' ? { ...d, jira: { key: 'LIV-7' } } : d) };
    for (const now of [ctx().now(), '2026-12-21T12:00:00Z']) {
      const g = releaseGate(c, 'LIV-7', { now, analysis: a });
      expect(withPolicyReview(g, (await policy.policyReviewFor(jiraOnly, { campaign: c }, { now })).dependents)).toBe(g);
    }
  });
});
