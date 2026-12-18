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
      body: { data: { jiraWorkItemHierarchy: { edges: [{ node: { __typename: 'JiraWorkItem', id: 'ari:cloud:jira:c:issue/5', key: 'LIV-5', summary: 'Teaser', status: { name: 'To Do' } } }, { node: { __typename: 'Other' } }, { node: null }] } } },
    });
    const out = await forgeGraph.hierarchy('ari:cloud:jira:c:issue/1', ['LINKED', 'CHILD']);
    expect(out.items).toEqual([{ ari: 'ari:cloud:jira:c:issue/5', key: 'LIV-5', summary: 'Teaser', status: 'To Do' }]);
    expect(calls[0]!.op).toBe('cutrecall_relatedDeliveries');
    expect(calls[0]!.variables).toEqual({ id: 'ari:cloud:jira:c:issue/1', kinds: ['LINKED', 'CHILD'] });
    expect(calls[0]!.query).toContain('jiraWorkItemHierarchy(id: $id, kinds: $kinds, first: 25)');
    expect(calls[0]!.query).not.toMatch(/cypherQuery/);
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

  it('echo succeeds only on the exact echoed string', async () => {
    responder = () => ({ status: 200, body: { data: { echo: 'cutrecall' } } });
    expect((await forgeGraph.echo()).ok).toBe(true);
    responder = () => ({ status: 200, body: { data: { echo: 'other' } } });
    expect((await forgeGraph.echo()).ok).toBe(false);
  });
});
