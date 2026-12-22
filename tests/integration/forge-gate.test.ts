/**
 * Contract tests for the Release Gate validator handler and the new Jira adapter calls, with
 * @forge/api, @forge/kvs and @forge/resolver mocked. They do not prove the live platform accepts them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

type Call = { as: 'user' | 'app'; path: string; init?: { method?: string; body?: string } };
const calls: Call[] = [];
let responder: (c: Call) => { status: number; body: unknown } = () => ({ status: 200, body: {} });
const store = new Map<string, unknown>();
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

vi.mock('@forge/api', () => {
  const route = (strings: TemplateStringsArray, ...vals: unknown[]) => strings.reduce((s, x, i) => s + x + (i < vals.length ? encodeURIComponent(String(vals[i])) : ''), '');
  const client = (as: 'user' | 'app') => ({
    requestJira: async (path: string, init?: Call['init']) => {
      const c = { as, path, ...(init ? { init } : {}) };
      calls.push(c);
      const r = responder(c);
      return res(r.status, r.body);
    },
    requestTeamworkGraph: async () => res(200, {}),
  });
  return { default: { asUser: () => client('user'), asApp: () => client('app') }, route };
});
vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k: string) => structuredClone(store.get(k)),
    set: async (k: string, v: unknown, o?: { keyPolicy?: string }) => {
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(k)) throw new Error('Key already exists');
      store.set(k, structuredClone(v));
    },
    delete: async (k: string) => void store.delete(k),
  },
}));
vi.mock('@forge/resolver', () => ({ default: class { define() {} getDefinitions() { return {}; } } }));

const { forgeJira, adfText, _resetFieldCache } = await import('../../backend/forge.ts');
const { releaseGateValidator, rovoDraftRestriction } = await import('../../backend/index.ts');
const svc = await import('../../backend/service.ts');
const { forgeKv } = await import('../../backend/forge.ts');
const { loadSample } = await import('../../packages/engine/src/index.ts');

const bundle = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'static', 'workbench', 'public', 'samples', 'racing.json'), 'utf8'));

beforeEach(() => {
  calls.length = 0;
  store.clear();
  responder = () => ({ status: 200, body: {} });
  _resetFieldCache();
});

describe('releaseGateValidator (jira:workflowValidator handler)', () => {
  const ctx = { accountId: 'acc-1', cloudId: 'c', installation: 'i', now: () => '2026-12-18T10:00:00Z', correlationId: 'x' };

  it('returns result false with the refusal message for a held delivery', async () => {
    const deps = { kv: forgeKv };
    await svc.saveCampaign(deps, ctx, loadSample(bundle).campaign, null, 'load');
    await svc.setMapping(deps, 'sample-livery-reveal', { issueKey: 'KAN-1', deliveryId: 'launch', source: 'manual' });
    const out = await releaseGateValidator({ issue: { id: '10001', key: 'KAN-1' }, user: { accountId: 'acc-2' }, context: { cloudId: 'c' } });
    expect(out.result).toBe(false);
    expect(out.errorMessage).toContain('Launch film is on Hold: output frames 204–215');
  });

  it('passes an unlinked work item and blocks a transition it cannot identify', async () => {
    expect(await releaseGateValidator({ issue: { key: 'KAN-9' } })).toEqual({ result: true });
    expect(await releaseGateValidator({})).toMatchObject({ result: false, errorMessage: expect.stringContaining('identify') });
  });

  it('fails closed with a readable message when the saved campaign cannot be read', async () => {
    store.set('campaign:current', 'sample-livery-reveal');
    store.set('campaign:sample-livery-reveal:head', { revision: 1, digest: 'x', chunks: 1, reports: [], savedAt: '', savedBy: '' });
    store.set('campaign:sample-livery-reveal:r1:c0', '{not json');
    const out = await releaseGateValidator({ issue: { key: 'KAN-1' } });
    expect(out.result).toBe(false);
    expect(out.errorMessage).toMatch(/^CutRecall could not check KAN-1\. The transition stays blocked/);
    // The parser's own error text is logged with a reference, never echoed into the Jira dialog.
    expect(out.errorMessage).not.toMatch(/JSON|position/);
    expect(out.errorMessage).toMatch(/Reference [0-9a-f]{12}/);
  });
});

describe('Release clearance adapter', () => {
  it('finds the app field by module key and writes values as the app, grouped by value', async () => {
    responder = (c) => {
      if (c.path === '/rest/api/3/field') return { status: 200, body: [{ id: 'summary' }, { id: 'customfield_10077', schema: { custom: 'ari:cloud:ecosystem::extension/app/env/static/release-clearance' } }] };
      return { status: 204, body: {} };
    };
    const out = await forgeJira.setReleaseClearance([{ issueId: '1', value: 'Hold' }, { issueId: '2', value: 'Clear' }, { issueId: '3', value: 'Hold' }]);
    expect(out.fieldId).toBe('customfield_10077');
    const write = calls.find((c) => c.path.startsWith('/rest/api/3/app/field/value'))!;
    expect(write.as).toBe('app');
    expect(calls.find((c) => c.path === '/rest/api/3/field')!.as).toBe('app');
    expect(JSON.parse(write.init!.body!)).toEqual({ updates: [{ customField: 'customfield_10077', issueIds: [1, 3], value: 'Hold' }, { customField: 'customfield_10077', issueIds: [2], value: 'Clear' }] });
  });

  it('never reuses one site\'s field ID for another site', async () => {
    // Module state outlives an invocation and the next one may belong to a different site.
    let fieldId = 'customfield_10077';
    responder = (c) => (c.path === '/rest/api/3/field' ? { status: 200, body: [{ id: fieldId, key: 'app__dev__release-clearance' }] } : { status: 204, body: {} });
    expect((await forgeJira.setReleaseClearance([{ issueId: '1', value: 'Hold' }], 'site-a')).fieldId).toBe('customfield_10077');
    fieldId = 'customfield_20020';
    expect((await forgeJira.setReleaseClearance([{ issueId: '9', value: 'Hold' }], 'site-b')).fieldId).toBe('customfield_20020');
    const writes = calls.filter((c) => c.path.startsWith('/rest/api/3/app/field/value')).map((c) => JSON.parse(c.init!.body!).updates[0].customField);
    expect(writes).toEqual(['customfield_10077', 'customfield_20020']);
    // The same site is read once, and a call that names no site is never served from the cache.
    calls.length = 0;
    await forgeJira.setReleaseClearance([{ issueId: '1', value: 'Clear' }], 'site-b');
    expect(calls.filter((c) => c.path === '/rest/api/3/field')).toHaveLength(0);
    await forgeJira.setReleaseClearance([{ issueId: '1', value: 'Clear' }]);
    expect(calls.filter((c) => c.path === '/rest/api/3/field')).toHaveLength(1);
  });

  it('explains a missing field and rejects non-numeric issue ids', async () => {
    responder = () => ({ status: 200, body: [{ id: 'summary' }] });
    await expect(forgeJira.setReleaseClearance([{ issueId: '1', value: 'Hold' }])).rejects.toThrow(/forge install --upgrade/);
    responder = (c) => (c.path === '/rest/api/3/field' ? { status: 200, body: [{ id: 'cf', key: 'appid__dev__release-clearance' }] } : { status: 204, body: {} });
    await expect(forgeJira.setReleaseClearance([{ issueId: '1 OR 1', value: 'Hold' }])).rejects.toThrow(/Invalid work item id/);
  });
});

describe('rovoDraftRestriction (Rovo action handler)', () => {
  const ctx = { accountId: 'acc-1', cloudId: 'c', installation: 'i', now: () => '2026-12-18T10:00:00Z', correlationId: 'x' };

  it('takes the user from the invocation context, reads the viewed work item and saves a draft only', async () => {
    await svc.saveCampaign({ kv: forgeKv }, ctx, loadSample(bundle).campaign, null, 'load');
    responder = (c) =>
      c.path.startsWith('/rest/api/3/issue/KAN-4/comment')
        ? { status: 200, body: { comments: [{ id: '9', created: 'x', author: { displayName: 'Legal' }, body: 'hold Cam 07 frames 240-252 until 6 pm IST' }] } }
        : { status: 404, body: {} };
    const out = (await rovoDraftRestriction({ campaignId: bundle.id, expectedRevision: '1', issueKey: 'see the ticket', context: { cloudId: 'c', jira: { issueKey: 'KAN-4' } } }, { principal: { accountId: 'acc-9' } })) as { proposed?: { frames: string }; state?: string; error?: string };
    expect(out.error).toBeUndefined();
    expect(out.proposed!.frames).toBe('240–252');
    expect(out.state).toBe('ready for the producer to confirm');
    responder = () => ({ status: 200, body: { id: '9', created: 'x', author: { displayName: 'Legal' }, body: 'hold Cam 07 frames 240-252 until 6 pm IST' } });
    const drafts = await svc.listDrafts({ kv: forgeKv, jira: forgeJira }, { ...ctx, accountId: 'acc-9' }, { campaignId: bundle.id, expectedRevision: 1 });
    expect(drafts[0]!.createdBy).toBe('acc-9');
    expect((await svc.currentCampaign({ kv: forgeKv }))!.campaign.restrictions[0]!.span).toEqual({ start: 240, end: 252 });
  });

  it('refuses without a signed-in user', async () => {
    expect(await rovoDraftRestriction({ text: 'hold Cam 07' })).toEqual({ error: 'No signed-in user; drafts must be attributable.' });
  });
});

describe('comments adapter', () => {
  it('reads the newest comments as the user and flattens ADF to text', async () => {
    responder = () => ({
      status: 200,
      body: { comments: [{ id: '7', created: '2026-12-18T09:00:00.000+0000', author: { displayName: 'Legal' }, body: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hold Cam 07 frames 240–251' }, { type: 'hardBreak' }, { type: 'text', text: 'until 6 pm IST' }] }] } }] },
    });
    const out = await forgeJira.comments('KAN-1', 5);
    expect(out).toEqual([{ id: '7', created: '2026-12-18T09:00:00.000+0000', author: 'Legal', text: 'Hold Cam 07 frames 240–251\nuntil 6 pm IST' }]);
    expect(calls[0]).toMatchObject({ as: 'user', path: '/rest/api/3/issue/KAN-1/comment?orderBy=-created&maxResults=5' });
    await expect(forgeJira.comments('KAN-1/../x', 5)).rejects.toThrow(/Invalid work item key/);
  });

  it('adfText handles plain strings, nested lists and mentions', () => {
    expect(adfText('plain')).toBe('plain');
    expect(adfText({ type: 'doc', content: [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { text: '@Priya' } }, { type: 'text', text: ' hold it' }] }] }] }] })).toBe('@Priya hold it');
  });
});
