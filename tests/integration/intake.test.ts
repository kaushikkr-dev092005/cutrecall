/** Embargo intake through the service with in-memory fakes. Contract only. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as svc from '../../backend/service.ts';
import * as rovo from '../../backend/rovo.ts';
import { applyDraft, analyzeCampaign, loadSample, type SampleBundle } from '../../packages/engine/src/index.ts';
import { FakeGraph, FakeJira, MemKv, ctx } from './fakes.ts';

const bundle = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'static', 'workbench', 'public', 'samples', 'racing.json'), 'utf8')) as SampleBundle;

const target = { campaignId: bundle.id, expectedRevision: 1 };
async function setup() {
  const deps = { kv: new MemKv(), jira: new FakeJira(), graph: new FakeGraph() };
  await svc.saveCampaign(deps, ctx(), loadSample(bundle).campaign, null, 'load sample');
  return deps;
}

describe('embargo intake (service)', () => {
  it('reads the newest comment that names a source, stores a pending draft and audits it', async () => {
    const deps = await setup();
    (deps.jira as FakeJira).commentsByKey.set('LIV-4', [
      { id: '11', author: 'Priya Nair', created: '2026-12-20T11:00:00Z', text: 'Thanks, looking now.' },
      { id: '10', author: 'Legal', created: '2026-12-20T10:55:00Z', text: 'Sponsor says: hold Cam 07 frames 240-252 until 6 pm IST.' },
    ]);
    const s = await svc.draftFromMessage(deps, ctx(), { ...target, issueKey: 'liv-4', via: 'rovo' });
    expect(s.state).toBe('pending');
    expect(s.draft.source).toMatchObject({ issueKey: 'LIV-4', commentId: '10', author: 'Legal' });
    expect(s.draft.restriction).toMatchObject({ id: 'embargo-7', revision: 2, span: { start: 240, end: 253 } });
    expect((await svc.listDrafts(deps, ctx(), target)).map((x) => x.draft.id)).toEqual([s.draft.id]);
    const trail = await svc.auditTrail(deps, 'sample-livery-reveal');
    expect(trail.at(-1)!.action).toBe('intake.draft');
    // The campaign itself is unchanged.
    expect((await svc.currentCampaign(deps))!.campaign.restrictions[0]!.span).toEqual({ start: 240, end: 252 });
  });

  it('a confirmed draft, once applied and saved, changes the analysis; the draft is marked applied', async () => {
    const deps = await setup();
    const s = await svc.draftFromMessage(deps, ctx(), { ...target, text: 'hold Cam 07 through 10:12 until 6 pm IST', via: 'workbench' });
    const cur = (await svc.currentCampaign(deps))!;
    const next = applyDraft(cur.campaign, s.draft, 'Priya Nair');
    await svc.saveCampaign(deps, ctx(), next, cur.revision, 'confirm draft');
    const list = await svc.setDraftState(deps, ctx(), { ...target, expectedRevision: 2 }, s.draft.id, 'applied');
    expect(list[0]!.state).toBe('applied');
    const a = analyzeCampaign((await svc.currentCampaign(deps))!.campaign);
    expect(a.deliveries.find((d) => d.delivery.id === 'bumper')!.status).toBe('hold');
  });

  it('rejects bad input and empty work items', async () => {
    const deps = await setup();
    await expect(svc.draftFromMessage(deps, ctx(), { ...target, via: 'rovo' })).rejects.toThrow(/instruction text or a work item key/);
    await expect(svc.draftFromMessage(deps, ctx(), { ...target, issueKey: 'not a key', via: 'rovo' })).rejects.toThrow(/PROJ-123/);
    await expect(svc.draftFromMessage(deps, ctx(), { ...target, issueKey: 'LIV-9', via: 'rovo' })).rejects.toThrow(/no comments/);
    await expect(svc.setDraftState(deps, ctx(), target, 'draft-missing', 'dismissed')).rejects.toThrow(/not found/);
  });

  it('the Rovo answer states the proposal, the assumptions, the open questions and that nothing changed yet', async () => {
    const deps = await setup();
    const s = await svc.draftFromMessage(deps, ctx(), { ...target, text: 'please hold the livery shot until 6 pm IST', via: 'rovo' });
    const cur = (await svc.currentCampaign(deps))!;
    const out = rovo.describeDraft(cur.campaign, cur.revision, s);
    expect(out.state).toBe('needs answers before it can be confirmed');
    expect(out.questions.join(' ')).toMatch(/Which source is restricted/);
    expect(out.next).toMatch(/Nothing changes until the producer confirms/);
    const ok = rovo.describeDraft(cur.campaign, cur.revision, await svc.draftFromMessage(deps, ctx(), { ...target, text: 'hold Cam 07 frames 240-252 until 6 pm IST', via: 'rovo' }));
    expect(ok.proposed).toMatchObject({ frames: '240–252', restrictedBefore: '2026-12-20 18:00 +05:30', revises: 'embargo-7 r1' });
  });
});

it('revoked comment access prevents disclosure through a saved rule, report or project reload', async () => {
  const deps = await setup();
  const message = { id: '9', author: 'Private reviewer', created: ctx().now(), text: 'hold Cam 07 frames 240-252 until 6 pm IST' };
  deps.jira.commentsByKey.set('LIV-1', [message]);
  const { draft } = await svc.draftFromMessage(deps, ctx(), { ...target, issueKey: 'LIV-1', via: 'workbench' });
  const prior = await svc.requireCampaign(deps, ctx(), target);
  const next = applyDraft(prior.campaign, draft, 'Producer');
  await svc.saveReviewedCampaign(deps, ctx(), next, 1, 'save');
  const check = { ...target, expectedRevision: 2 };
  expect((await svc.evidence(deps, ctx(), check)).json.savedRevision).toBe(2);
  deps.jira.commentsByKey.clear();
  await expect(svc.evidence(deps, ctx('other'), check)).rejects.toThrow(/access/);
  await expect(svc.openCampaign(deps, ctx(), bundle.id)).rejects.toThrow(/access/);
});
