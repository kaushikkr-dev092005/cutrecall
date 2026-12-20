/**
 * Contract tests for backend/forge.ts with @forge/api and @forge/kvs mocked. They check request
 * shapes, response parsing and error mapping. They do not prove the live platform accepts them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { kind: string; path?: string; init?: { method?: string; body?: string }; query?: string; variables?: unknown; op?: string }[] = [];
let responder: (c: (typeof calls)[number]) => { status: number; body: unknown } = () => ({ status: 200, body: {} });
const store = new Map<string, unknown>();

const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

vi.mock('@forge/api', () => {
  const route = (strings: TemplateStringsArray, ...vals: unknown[]) => strings.reduce((s, x, i) => s + x + (i < vals.length ? encodeURIComponent(String(vals[i])) : ''), '');
  const asUser = () => ({
    requestJira: async (path: string, init?: { method?: string; body?: string }) => {
      const c = { kind: 'jira', path, init };
      calls.push(c);
      const r = responder(c);
      return res(r.status, r.body);
    },
    requestTeamworkGraph: async (query: string, variables?: unknown, op?: string) => {
      const c = { kind: 'twg', query, variables, op };
      calls.push(c);
      const r = responder(c);
      return res(r.status, r.body);
    },
  });
  return { default: { asUser }, asUser, route };
});

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k: string) => store.get(k),
    set: async (k: string, v: unknown, o?: { keyPolicy?: string }) => {
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(k)) throw new Error('Key already exists');
      store.set(k, v);
    },
    delete: async (k: string) => void store.delete(k),
  },
}));

const { forgeGraph, forgeJira, forgeKv } = await import('../../backend/forge.ts');

beforeEach(() => {
  calls.length = 0;
  store.clear();
  responder = () => ({ status: 200, body: {} });
});

describe('forgeKv', () => {
  it('setIfAbsent maps an existing key to false and other errors through', async () => {
    expect(await forgeKv.setIfAbsent('a', 1)).toBe(true);
    expect(await forgeKv.setIfAbsent('a', 2)).toBe(false);
    expect(await forgeKv.get('a')).toBe(1);
  });
});

describe('forgeJira', () => {
  it('creates a work item with a JSON body and returns its key', async () => {
    responder = () => ({ status: 201, body: { id: '10001', key: 'LIV-7' } });
    const out = await forgeJira.create({ summary: 'x' });
    expect(out).toEqual({ id: '10001', key: 'LIV-7' });
    expect(calls[0]!.path).toBe('/rest/api/3/issue');
    expect(calls[0]!.init!.method).toBe('POST');
    expect(JSON.parse(calls[0]!.init!.body!)).toEqual({ fields: { summary: 'x' } });
  });

  it('labels permission errors and keeps the status', async () => {
    responder = () => ({ status: 403, body: { errorMessages: ['nope'] } });
    await expect(forgeJira.create({})).rejects.toMatchObject({ status: 403, message: expect.stringContaining('permission denied') });
  });

  it('returns null for a missing work item', async () => {
    responder = () => ({ status: 404, body: {} });
    expect(await forgeJira.issue('LIV-404')).toBeNull();
    expect(calls[0]!.path).toBe('/rest/api/3/issue/LIV-404?fields=summary,status,assignee');
  });

  it('searches by token with escaped JQL and rejects unsafe input', async () => {
    responder = () => ({ status: 200, body: { issues: [{ key: 'LIV-3' }] } });
    expect(await forgeJira.searchToken('LIV', 'CR-0123456789')).toEqual(['LIV-3']);
    expect(calls[0]!.path).toBe('/rest/api/3/search/jql');
    expect(JSON.parse(calls[0]!.init!.body!).jql).toBe('project = "LIV" AND (labels = "CR-0123456789" OR summary ~ "\\"CR-0123456789\\"")');
    await expect(forgeJira.searchToken('LIV" OR 1=1', 'CR-0123456789')).rejects.toThrow(/Invalid/);
    await expect(forgeJira.searchToken('LIV', 'x" OR summary ~ "a')).rejects.toThrow(/Invalid/);
  });

  it('discovers projects, issue types and required create fields', async () => {
    responder = (c) => {
      if (c.path!.startsWith('/rest/api/3/project/search')) return { status: 200, body: { values: [{ id: '1', key: 'LIV', name: 'Livery' }] } };
      if (c.path === '/rest/api/3/issue/createmeta/LIV/issuetypes') return { status: 200, body: { issueTypes: [{ id: '10001', name: 'Task', subtask: false }, { id: '10002', name: 'Sub-task', subtask: true }] } };
      if (c.path === '/rest/api/3/issue/createmeta/LIV/issuetypes/10001') return { status: 200, body: { fields: [{ fieldId: 'summary', required: true }, { fieldId: 'labels', required: false }] } };
      return { status: 500, body: {} };
    };
    expect(await forgeJira.projects()).toEqual([{ id: '1', key: 'LIV', name: 'Livery', issueTypes: [{ id: '10001', name: 'Task', subtask: false, fields: ['summary', 'labels'], required: ['summary'] }] }]);
  });
});

describe('forgeGraph', () => {
  it('runs the curated jiraWorkItemHierarchy query as the user and keeps only work items', async () => {
    responder = () => ({
      status: 200,
      body: { data: { jiraWorkItemHierarchy: { edges: [{ node: { __typename: 'JiraWorkItem', id: 'ari:cloud:jira:c:issue/5', key: 'LIV-5', status: { name: 'To Do', statusCategory: { key: 'new' } } } }, { node: { __typename: 'Other' } }, { node: null }] } } },
    });
    const out = await forgeGraph.hierarchy('ari:cloud:jira:c:issue/1', ['LINKED', 'CHILD']);
    expect(out.items).toEqual([{ ari: 'ari:cloud:jira:c:issue/5', key: 'LIV-5', status: 'To Do', statusCategory: 'new' }]);
    expect(calls[0]!.op).toBe('cutrecall_relatedDeliveries');
    expect(calls[0]!.variables).toEqual({ id: 'ari:cloud:jira:c:issue/1', kinds: ['LINKED', 'CHILD'], after: null });
    expect(calls[0]!.query).toContain('jiraWorkItemHierarchy(id: $id, kinds: $kinds, first: 25, after: $after)');
    expect(calls[0]!.query).toContain('statusCategory { key }');
    expect(calls[0]!.query).not.toMatch(/cypherQuery|summary/);
    expect(out.truncated).toBe(true); // hidden or malformed edges cannot establish removal
  });

  it('a GraphQL response without data is unavailable, never an empty result', async () => {
    responder = () => ({ status: 200, body: { data: null, errors: [{ message: 'User is not permitted to query this organization' }] } });
    await expect(forgeGraph.hierarchy('ari:x', ['LINKED'])).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('not permitted') });
  });

  it('an HTTP failure is unavailable and keeps the status', async () => {
    responder = () => ({ status: 503, body: { message: 'busy' } });
    await expect(forgeGraph.hierarchy('ari:x', ['LINKED'])).rejects.toMatchObject({ code: 'unavailable', status: 503 });
  });

  it('a real empty hierarchy is empty, and a further page is reported as truncated', async () => {
    responder = () => ({ status: 200, body: { data: { jiraWorkItemHierarchy: { edges: [], pageInfo: { hasNextPage: false } } } } });
    expect(await forgeGraph.hierarchy('ari:x', ['LINKED'])).toMatchObject({ items: [], truncated: false });
    responder = () => ({ status: 200, body: { data: { jiraWorkItemHierarchy: { edges: [{ node: { __typename: 'JiraWorkItem', id: 'a', key: 'LIV-9' } }], pageInfo: { hasNextPage: true, endCursor: 'c1' } } } } });
    expect(await forgeGraph.hierarchy('ari:x', ['LINKED'])).toMatchObject({ items: [{ key: 'LIV-9' }], truncated: true });
  });

  it('reads the next cursor and deduplicates a repeated work item', async () => {
    responder = c => {
      const second = (c.variables as { after: string }).after === 'p2';
      const edges = (second ? ['1', '2'] : ['1']).map(id => ({ node: {
        __typename: 'JiraWorkItem', id: 'ari:' + id, key: 'LIV-' + id,
        status: { name: 'Delivered', statusCategory: { key: 'done' } },
      } }));
      return { status: 200, body: { data: { jiraWorkItemHierarchy: { edges,
        pageInfo: { hasNextPage: !second, endCursor: second ? null : 'p2' } } } } };
    };
    const answer = await forgeGraph.hierarchy('ari:x', ['LINKED']);
    expect(calls).toHaveLength(2);
    expect(answer.pages).toBe(2);
    expect(answer.items.map(x => x.key)).toEqual(['LIV-1', 'LIV-2']);
    expect(answer.items[1]?.statusCategory).toBe('done');
    expect(answer.truncated).toBe(false);
  });

  it('stops at four pages and treats a missing edges array as an outage', async () => {
    responder = () => ({ status: 200, body: { data: { jiraWorkItemHierarchy: { edges: [],
      pageInfo: { hasNextPage: true, endCursor: String(calls.length) } } } } });
    expect(await forgeGraph.hierarchy('ari:x', ['CHILD'])).toMatchObject({ pages: 4, truncated: true });
    responder = () => ({ status: 200, body: { data: { jiraWorkItemHierarchy: { pageInfo: { hasNextPage: false } } } } });
    await expect(forgeGraph.hierarchy('ari:x', ['CHILD'])).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('echo succeeds only on the exact echoed string', async () => {
    responder = () => ({ status: 200, body: { data: { echo: 'cutrecall' } } });
    expect((await forgeGraph.echo()).ok).toBe(true);
    responder = () => ({ status: 200, body: { data: { echo: 'other' } } });
    expect((await forgeGraph.echo()).ok).toBe(false);
  });
});

describe('Forge entry points with simulated platform transport', () => {
  it('gets a new graph answer from the GET action and refuses to use a reference from another user', async () => {
    const { racing } = await import('../../packages/engine/test/helpers.ts');
    const { resolver, rovoCheckHandoff } = await import('../../backend/index.ts');
    const { campaign } = racing();
    const invoke = (functionKey: string, payload: object) => resolver({ call: { functionKey, payload },
      context: { cloudId: 'cloud-1' } }, { principal: { accountId: 'acc-1' }, installContext: 'site' }) as
        Promise<{ ok: boolean; data: { revision: number; digest: string; reference: string } }>;
    let done = true;
    responder = c => c.kind === 'jira'
      ? { status: 200, body: { id: '1001', key: c.path?.includes('LIV-5') ? 'LIV-5' : 'LIV-1', fields: {} } }
      : { status: 200, body: { data: { jiraWorkItemHierarchy: {
        edges: [{ node: { __typename: 'JiraWorkItem', id: 'ari:cloud:jira:cloud-1:issue/1005', key: 'LIV-5',
          status: { name: done ? 'Closed' : 'Reviewing', statusCategory: { key: done ? 'done' : 'indeterminate' } } } }],
        pageInfo: { hasNextPage: false },
      } } } };
    const saved = await invoke('saveCampaign', { campaign, expectedRevision: null });
    expect(saved.ok).toBe(true);
    expect((await invoke('setMapping', { campaignId: campaign.id, issueKey: 'LIV-5', deliveryId: 'teaser' })).ok).toBe(true);
    const read = await invoke('refreshGraph', { issueKey: 'LIV-1', campaignId: campaign.id, expectedRevision: 1, digest: saved.data.digest });
    expect(read.ok).toBe(true);
    const input = { reference: read.data.reference.toLowerCase(), accountId: 'acc-1' };
    const previous = structuredClone(store);
    expect(await rovoCheckHandoff(input, { accountId: 'acc-2' })).toMatchObject({ verified: false, state: 'unknown' });
    expect(await rovoCheckHandoff(input, { accountId: 'acc-1' })).toMatchObject({ changedSinceWorkbench: false, jiraDoneButBlocked: 1 });
    done = false;
    expect(await rovoCheckHandoff(input, { accountId: 'acc-1' })).toMatchObject({ changedSinceWorkbench: true, jiraDoneButBlocked: 0 });
    expect(calls.filter(x => x.kind === 'twg')).toHaveLength(3);
    expect(await invoke('confirmGraphPreview', input)).toMatchObject({ ok: false, code: 'conflict' });
    done = true;
    expect(await invoke('confirmGraphPreview', input)).toMatchObject({ ok: true, data: { digest: expect.any(String) } });
    expect(store).toEqual(previous);
    responder = () => ({ status: 403, body: { message: 'secret text' } });
    const denied = await rovoCheckHandoff(input, { accountId: 'acc-1' });
    expect(denied).toMatchObject({ verified: false, state: 'unknown' });
    expect(JSON.stringify(denied)).not.toMatch(/secret text|LIV-5/);
  });
});
