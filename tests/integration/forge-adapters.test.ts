/**
 * Contract tests for backend/forge.ts with @forge/api and @forge/kvs mocked. They check request
 * shapes, response parsing and error mapping. They do not prove the live platform accepts them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: { kind: string; path?: string; init?: { method?: string; body?: string }; query?: string; variables?: unknown; op?: string }[] = [];
let responder: (c: (typeof calls)[number]) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }> = () => ({ status: 200, body: {} });
const store = new Map<string, unknown>();
/** Options passed to kvs.set, in order. */
const kvsSets: { key: string; options?: unknown }[] = [];
/** When set, kvs.set throws whatever this returns (undefined: behave normally). */
let kvsFailure: ((key: string, options?: { ttl?: unknown; keyPolicy?: string }) => unknown) | null = null;

const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });

vi.mock('@forge/api', () => {
  const route = (strings: TemplateStringsArray, ...vals: unknown[]) => strings.reduce((s, x, i) => s + x + (i < vals.length ? encodeURIComponent(String(vals[i])) : ''), '');
  const asUser = () => ({
    requestJira: async (path: string, init?: { method?: string; body?: string }) => {
      const c = { kind: 'jira', path, init };
      calls.push(c);
      const r = await responder(c);
      return res(r.status, r.body);
    },
    requestTeamworkGraph: async (query: string, variables?: unknown, op?: string) => {
      const c = { kind: 'twg', query, variables, op };
      calls.push(c);
      const r = await responder(c);
      return res(r.status, r.body);
    },
  });
  return { default: { asUser }, asUser, route };
});

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k: string) => store.get(k),
    set: async (k: string, v: unknown, o?: { keyPolicy?: string; ttl?: unknown }) => {
      kvsSets.push({ key: k, ...(o === undefined ? {} : { options: o }) });
      const failure = kvsFailure?.(k, o);
      if (failure !== undefined) throw failure;
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(k)) throw new Error('Key already exists');
      store.set(k, v);
    },
    delete: async (k: string) => void store.delete(k),
  },
}));

const { forgeGraph, forgeJira, forgeKv, _resetKvTtl } = await import('../../backend/forge.ts');

beforeEach(() => {
  calls.length = 0;
  store.clear();
  kvsSets.length = 0;
  kvsFailure = null;
  _resetKvTtl();
  responder = () => ({ status: 200, body: {} });
});

/** Shaped like @forge/kvs ForgeKvsAPIError: a code from the response body and the HTTP details. */
const kvsApiError = (code: string, message: string, status: number) => Object.assign(new Error(message), { name: 'ForgeKvsError', code, responseDetails: { status, statusText: '' } });

describe('forgeKv', () => {
  it('setIfAbsent maps an existing key to false and other errors through', async () => {
    expect(await forgeKv.setIfAbsent('a', 1)).toBe(true);
    expect(await forgeKv.setIfAbsent('a', 2)).toBe(false);
    expect(await forgeKv.get('a')).toBe(1);
  });

  it('passes a TTL in seconds to the store with FAIL_IF_EXISTS, and on plain sets only when asked', async () => {
    await forgeKv.setIfAbsent('lock', 1, { ttlSeconds: 600 });
    await forgeKv.set('lock', 2, { ttlSeconds: 600 });
    await forgeKv.set('plain', 3);
    await forgeKv.setIfAbsent('plain-new', 4);
    expect(kvsSets).toEqual([
      { key: 'lock', options: { keyPolicy: 'FAIL_IF_EXISTS', ttl: { value: 600, unit: 'SECONDS' } } },
      { key: 'lock', options: { ttl: { value: 600, unit: 'SECONDS' } } },
      { key: 'plain' },
      { key: 'plain-new', options: { keyPolicy: 'FAIL_IF_EXISTS' } },
    ]);
  });

  it('recognises an existing key from the error code or HTTP status before the message', async () => {
    kvsFailure = () => kvsApiError('KEY_ALREADY_EXISTS', 'Conflict', 409);
    expect(await forgeKv.setIfAbsent('a', 1)).toBe(false);
    kvsFailure = () => kvsApiError('CONFLICT', 'Write refused', 409);
    expect(await forgeKv.setIfAbsent('a', 1)).toBe(false);
    kvsFailure = () => kvsApiError('PRECONDITION_FAILED', 'The key policy was not met', 412);
    expect(await forgeKv.setIfAbsent('a', 1)).toBe(false);
  });

  it('falls back to the message when the client gives only a generic code', async () => {
    // The real client always sets a code; UNKNOWN_ERROR when the response body has none.
    kvsFailure = () => kvsApiError('BAD_REQUEST', 'Key already exists', 400);
    expect(await forgeKv.setIfAbsent('a', 1)).toBe(false);
    kvsFailure = () => kvsApiError('UNKNOWN_ERROR', 'The key exists', 400);
    expect(await forgeKv.setIfAbsent('a', 1)).toBe(false);
    const generic = kvsApiError('UNKNOWN_ERROR', 'Unexpected error in Forge KVS API', 400);
    kvsFailure = () => generic;
    await expect(forgeKv.setIfAbsent('a', 1)).rejects.toBe(generic);
  });

  it('rethrows every other storage error, including one whose message mentions a missing key', async () => {
    for (const e of [
      kvsApiError('KEY_NOT_FOUND', 'Key does not exist', 404),
      kvsApiError('PERMISSION_DENIED', 'Key exists but access is denied', 403),
      kvsApiError('INTERNAL_SERVER_ERROR', 'Unexpected error', 500),
      new Error('Key does not exist'),
      new Error('socket hang up'),
    ]) {
      kvsFailure = () => e;
      await expect(forgeKv.setIfAbsent('a', 1)).rejects.toBe(e);
    }
  });

  it('keeps working without a TTL when the store refuses the TTL option', async () => {
    kvsFailure = (_k, o) => (o?.ttl ? kvsApiError('VALIDATION_ERROR', 'ttl is not supported', 400) : undefined);
    expect(await forgeKv.setIfAbsent('lock', 1, { ttlSeconds: 600 })).toBe(true);
    expect(await forgeKv.setIfAbsent('lock', 2, { ttlSeconds: 600 })).toBe(false);
    await forgeKv.set('lock', 3, { ttlSeconds: 600 });
    expect(store.get('lock')).toBe(3);
    // After one refusal the option is no longer sent.
    expect(kvsSets.filter((s) => (s.options as { ttl?: unknown } | undefined)?.ttl)).toHaveLength(1);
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

  it('reads metadata for many projects in parallel within a fixed limit, keeping order and shape', async () => {
    let inFlight = 0;
    let peak = 0;
    const keys = Array.from({ length: 12 }, (_, i) => `P${String.fromCharCode(65 + i)}`);
    responder = async (c) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      const path = c.path!;
      if (path.startsWith('/rest/api/3/project/search')) return { status: 200, body: { values: keys.map((key, i) => ({ id: String(i), key, name: key })) } };
      const types = path.match(/^\/rest\/api\/3\/issue\/createmeta\/([A-Z]+)\/issuetypes$/);
      if (types) return { status: 200, body: { issueTypes: [{ id: '1', name: 'Task', subtask: false }, { id: '2', name: 'Bug', subtask: false }, { id: '3', name: 'Sub', subtask: true }] } };
      const fields = path.match(/^\/rest\/api\/3\/issue\/createmeta\/([A-Z]+)\/issuetypes\/(\d)$/);
      if (fields) return { status: 200, body: { fields: [{ fieldId: 'summary', required: true }, { fieldId: `f-${fields[1]}-${fields[2]}`, required: false }] } };
      return { status: 500, body: {} };
    };
    const out = await forgeJira.projects();
    expect(out.map((p) => p.key)).toEqual(keys);
    expect(out[3]!.issueTypes).toEqual([
      { id: '1', name: 'Task', subtask: false, fields: ['summary', 'f-PD-1'], required: ['summary'] },
      { id: '2', name: 'Bug', subtask: false, fields: ['summary', 'f-PD-2'], required: ['summary'] },
    ]);
    expect(calls).toHaveLength(1 + 12 + 24);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(6);
  });

  it('a failing metadata read fails the listing and stops starting new reads', async () => {
    responder = (c) => {
      if (c.path!.startsWith('/rest/api/3/project/search')) return { status: 200, body: { values: Array.from({ length: 30 }, (_, i) => ({ id: String(i), key: `P${i}`, name: 'p' })) } };
      return { status: 403, body: {} };
    };
    await expect(forgeJira.projects()).rejects.toMatchObject({ status: 403 });
    expect(calls.length).toBeLessThan(1 + 30);
  });

  it('reads one project with only the selected type and its create fields', async () => {
    responder = (c) => {
      if (c.path === '/rest/api/3/project/search?keys=LIV&action=create&maxResults=1') return { status: 200, body: { values: [{ id: '1', key: 'LIV', name: 'Livery' }] } };
      if (c.path === '/rest/api/3/issue/createmeta/LIV/issuetypes') return { status: 200, body: { issueTypes: [{ id: '10001', name: 'Task', subtask: false }, { id: '10002', name: 'Bug', subtask: false }] } };
      if (c.path === '/rest/api/3/issue/createmeta/LIV/issuetypes/10002') return { status: 200, body: { fields: [{ fieldId: 'summary', required: true }, { fieldId: 'assignee', required: false }] } };
      return { status: 500, body: {} };
    };
    expect(await forgeJira.project('LIV', '10002')).toEqual({ id: '1', key: 'LIV', name: 'Livery', issueTypes: [{ id: '10002', name: 'Bug', subtask: false, fields: ['summary', 'assignee'], required: ['summary'] }] });
    expect(calls).toHaveLength(3);
    calls.length = 0;
    expect(await forgeJira.project('LIV', '99999')).toEqual({ id: '1', key: 'LIV', name: 'Livery', issueTypes: [] });
    expect(calls).toHaveLength(2);
  });

  it('returns null for a project the user cannot create in, and never sends an unsafe key', async () => {
    responder = () => ({ status: 200, body: { values: [] } });
    expect(await forgeJira.project('NOPE', '1')).toBeNull();
    calls.length = 0;
    expect(await forgeJira.project('LIV&keys=OTHER', '1')).toBeNull();
    expect(await forgeJira.project('LIV', '1/../2')).toBeNull();
    expect(calls).toHaveLength(0);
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
    expect((await invoke('setMapping', { campaignId: campaign.id, expectedRevision: 1, digest: saved.data.digest, issueKey: 'LIV-5', deliveryId: 'teaser' })).ok).toBe(true);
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

describe('Reviewed graph saves through the Forge resolver', () => {
  async function preview() {
    const { racing } = await import('../../packages/engine/test/helpers.ts');
    const { projectLinks } = await import('../../packages/engine/src/index.ts');
    const { resolver } = await import('../../backend/index.ts');
    const { campaign } = racing();
    const invoke = async (functionKey: string, payload: object, accountId = 'acc-1') =>
      resolver({ call: { functionKey, payload }, context: { cloudId: 'cloud-1' } },
        { principal: { accountId }, installContext: 'site' }) as Promise<{ ok: boolean; data: any; error?: string }>;
    const graph = { linked: true, partial: false, done: true };
    responder = c => c.kind === 'jira'
      ? { status: 200, body: { id: c.path?.includes('LIV-5') ? '1005' : '1001', key: c.path?.includes('LIV-5') ? 'LIV-5' : 'LIV-1', fields: {} } }
      : { status: 200, body: { data: { jiraWorkItemHierarchy: {
        edges: graph.linked ? [{ node: { __typename: 'JiraWorkItem', id: 'ari:cloud:jira:cloud-1:issue/1005', key: 'LIV-5',
          status: { name: graph.done ? 'Delivered' : 'Open', statusCategory: { key: graph.done ? 'done' : 'new' } } } }] : [],
        pageInfo: { hasNextPage: graph.partial, endCursor: null },
      } } } };
    const saved = await invoke('saveCampaign', { campaign, expectedRevision: null });
    const target = { campaignId: campaign.id, expectedRevision: 1, digest: saved.data.digest };
    expect(await invoke('setMapping', { ...target, issueKey: 'LIV-5', deliveryId: 'teaser' })).toMatchObject({ ok: true });
    const { data } = await invoke('refreshGraph', { ...target, issueKey: 'LIV-1' });
    const graphReview = { reference: data.reference, decisionDigest: data.decisionDigest };
    expect(await invoke('confirmGraphPreview', graphReview)).toMatchObject({ ok: true });
    const payload = { campaign: projectLinks(campaign, data.delta, 'LIV-1'), expectedRevision: 1, graphReview };
    return { invoke, payload, graph, target };
  }

  it.each(['unlink', 'reopen', 'partial', 'forged', 'omitted', 'unreviewed edit', 'another viewer'])('refuses %s at final save without syncing clearance', async mode => {
    const { invoke, payload, graph } = await preview();
    const before = structuredClone(store);
    if (mode === 'unlink') graph.linked = false;
    if (mode === 'reopen') graph.done = false;
    if (mode === 'partial') graph.partial = true;
    if (mode === 'forged') payload.graphReview.decisionDigest = 'wrong';
    if (mode === 'unreviewed edit') payload.campaign = { ...payload.campaign, restrictions: [] };
    const result = await invoke('saveCampaign', mode === 'omitted' ? { ...payload, graphReview: undefined } : payload,
      mode === 'another viewer' ? 'other' : 'acc-1');
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/read linked work|preview/i);
    expect(store).toEqual(before);
  });

  it('persists only the recomputed projection with its check time and allows later editorial saves', async () => {
    const { invoke, payload } = await preview();
    const result = await invoke('saveCampaign', payload);
    expect(result).toMatchObject({ ok: true, data: { revision: 2, graphReadAt: expect.any(String) } });
    expect(calls.filter(x => x.kind === 'twg')).toHaveLength(3);
    expect(await invoke('saveCampaign', { campaign: { ...payload.campaign, label: 'New title' }, expectedRevision: 2 })).toMatchObject({ ok: true });
  });
});

describe('Campaign and viewer isolation', () => {
  async function projects() {
    const { racing, bundle } = await import('../../packages/engine/test/helpers.ts');
    const { loadSample } = await import('../../packages/engine/src/index.ts');
    const { resolver, rovoTraceExposure } = await import('../../backend/index.ts');
    const invoke = async (functionKey: string, payload: object, accountId = 'acc-1') =>
      resolver({ call: { functionKey, payload }, context: { cloudId: 'cloud-1' } },
        { principal: { accountId }, installContext: 'site' }) as Promise<{ ok: boolean; data: any; error?: string }>;
    const a = racing().campaign, b = loadSample(bundle('documentary')).campaign;
    const first = await invoke('saveCampaign', { campaign: a });
    const second = await invoke('saveCampaign', { campaign: b }, 'acc-2');
    const target = { campaignId: a.id, expectedRevision: 1, digest: first.data.digest };
    const other = { campaignId: b.id, expectedRevision: 1, digest: second.data.digest };
    return { a, b, target, other, invoke, rovoTraceExposure };
  }

  it('pins the saved selection, incidents, evidence, audit and Rovo to the requested campaign', async () => {
    const { a, b, target, other, invoke, rovoTraceExposure } = await projects();
    expect((await invoke('getState', {})).data.campaign.id).toBe(a.id);
    expect((await invoke('getState', {}, 'acc-2')).data.campaign.id).toBe(b.id);
    expect((await invoke('previewIncident', target)).data.campaignId).toBe(a.id);
    expect((await invoke('evidence', target)).data.json.campaign.id).toBe(a.id);
    expect((await invoke('auditTrail', target)).data[0].actor).toBe('acc-1');
    expect(await rovoTraceExposure(target, { accountId: 'acc-1' })).toMatchObject({ campaign: a.label });
    expect(await rovoTraceExposure(other, { accountId: 'acc-2' })).toMatchObject({ campaign: b.label });
    for (const action of ['previewIncident', 'listDrafts', 'auditTrail', 'evidence']) {
      expect((await invoke(action, { ...target, expectedRevision: 0 })).ok).toBe(false);
      expect((await invoke(action, { ...target, digest: other.digest })).ok).toBe(false);
      expect((await invoke(action, {})).ok).toBe(false);
    }
  });

  it('does not repeat private comments to another viewer or after Jira withdraws access', async () => {
    const { target, invoke } = await projects();
    const comment = { id: '7', created: '2026-12-20T09:00:00Z', author: { displayName: 'Legal' }, body: 'Confidential hold Cam 07 frames 240-252 until 6 pm IST' };
    responder = c => ({ status: 200, body: c.path?.includes('comment/7') ? comment :
      c.path?.includes('comment') ? { comments: [comment] } : { key: 'LIV-4', id: '1004', fields: {} } });
    const created = await invoke('draftFromMessage', { ...target, issueKey: 'LIV-4' });
    expect(created.data.campaignId).toBe(target.campaignId);
    expect((await invoke('listDrafts', target)).data).toHaveLength(1);
    expect((await invoke('listDrafts', target, 'acc-2')).data).toEqual([]);
    const change = { ...target, id: created.data.draft.id, state: 'dismissed' };
    expect((await invoke('setDraftState', change, 'acc-2')).ok).toBe(false);
    responder = () => ({ status: 403, body: { message: 'Confidential' } });
    expect((await invoke('listDrafts', target)).data).toEqual([]);
    expect((await invoke('setDraftState', change)).ok).toBe(false);
    expect(JSON.stringify(await invoke('evidence', target))).not.toMatch(/Confidential|LIV-4/);
  });

  it('requires confirmation before replacing an existing mapping and rejects stale reviews', async () => {
    const { target, invoke } = await projects();
    responder = () => ({ status: 200, body: { id: '1005', key: 'LIV-5', fields: {} } });
    const mapping = { ...target, issueKey: 'LIV-5', deliveryId: 'teaser' };
    expect((await invoke('setMapping', mapping)).ok).toBe(true);
    const correction = { ...mapping, deliveryId: 'launch' };
    expect((await invoke('setMapping', correction)).ok).toBe(false);
    const review = await invoke('reviewMapping', correction);
    expect(review.data).toMatchObject({ previous: 'teaser', next: 'launch' });
    expect((await invoke('setMapping', { ...correction, previous: review.data.previous })).ok).toBe(true);
    expect((await invoke('setMapping', { ...mapping, previous: review.data.previous })).ok).toBe(false);
  });
});

it('treats contradictory work item identities and missing status categories as incomplete', async () => {
  for (const rows of [[['LIV-1','1','done'], ['LIV-2','1','done']], [['LIV-3','3',null]]]) {
    responder = () => ({ status: 200, body: { data: { jiraWorkItemHierarchy: {
      edges: rows.map(([key, id, category]) => ({ node: { __typename: 'JiraWorkItem', id, key,
        status: { name: 'Closed', statusCategory: category ? { key: category } : null } } })),
      pageInfo: { hasNextPage: false },
    } } } });
    expect((await forgeGraph.hierarchy('ari:x', ['LINKED'])).truncated).toBe(true);
  }
});
