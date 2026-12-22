/**
 * Tests for the Forge entry points in backend/index.ts and the payload validation in backend/input.ts.
 * @forge/resolver, @forge/api and @forge/kvs are mocked: these check what crosses the trust boundary,
 * not that the live platform accepts it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as input from '../../backend/input.ts';

type Handler = (req: { payload?: unknown; context?: unknown }) => Promise<{ ok: boolean; error?: string; code?: string; data?: unknown }>;
const handlers = new Map<string, Handler>();
const jiraCalls: string[] = [];
let jiraStatus = 200;
let jiraBody: unknown = {};
let kvFailure: Error | null = null;
const store = new Map<string, unknown>();

vi.mock('@forge/resolver', () => ({
  default: class {
    define(name: string, fn: Handler) {
      handlers.set(name, fn);
    }
    getDefinitions() {
      return handlers;
    }
  },
}));

vi.mock('@forge/api', () => {
  const route = (strings: TemplateStringsArray, ...vals: unknown[]) => strings.reduce((s, x, i) => s + x + (i < vals.length ? encodeURIComponent(String(vals[i])) : ''), '');
  const client = () => ({
    requestJira: async (path: string) => {
      jiraCalls.push(path);
      return { ok: jiraStatus >= 200 && jiraStatus < 300, status: jiraStatus, json: async () => jiraBody, text: async () => JSON.stringify(jiraBody) };
    },
    requestTeamworkGraph: async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '{}' }),
  });
  return { default: { asUser: client, asApp: client }, asUser: client, asApp: client, route };
});

vi.mock('@forge/kvs', () => ({
  kvs: {
    get: async (k: string) => {
      if (kvFailure) throw kvFailure;
      return store.get(k);
    },
    set: async (k: string, v: unknown, o?: { keyPolicy?: string }) => {
      if (kvFailure) throw kvFailure;
      if (o?.keyPolicy === 'FAIL_IF_EXISTS' && store.has(k)) throw new Error('Key already exists');
      store.set(k, v);
    },
    delete: async (k: string) => void store.delete(k),
  },
}));

const entry = await import('../../backend/index.ts');
const call = (name: string, payload?: unknown, context: unknown = { accountId: 'acc-1', cloudId: 'cloud-1' }) => handlers.get(name)!({ payload, context });

beforeEach(() => {
  jiraCalls.length = 0;
  jiraStatus = 200;
  jiraBody = {};
  kvFailure = null;
  store.clear();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('payload validation', () => {
  it('keeps known plan options and drops everything else', () => {
    expect(input.planOptions({ mode: 'allow-rescheduling', locked: ['short'], surprise: { nested: true }, __proto__: { polluted: 1 } })).toEqual({ mode: 'allow-rescheduling', locked: ['short'] });
    expect(input.planOptions(undefined)).toEqual({});
  });

  it('refuses negative, non-finite or non-numeric effort weights', () => {
    for (const bad of [{ slip: -1 }, { substitute: Number.NaN }, { reExport: Infinity }, { review: '2' }, { maxSlipFrames: 1.5 }]) {
      expect(() => input.planOptions({ costs: bad })).toThrow(/Effort weight|maxSlipFrames/);
    }
    expect(input.planOptions({ costs: { slip: 0, reExport: 1 } })).toEqual({ costs: { slip: 0, reExport: 1 } });
  });

  it('lets a caller lower the search budget but never raise it', () => {
    expect(input.planOptions({ timeBudgetMs: 60_000, nodeLimit: 1e12 })).toEqual({ timeBudgetMs: input.MAX_TIME_BUDGET_MS, nodeLimit: input.MAX_NODE_LIMIT });
    expect(input.planOptions({ timeBudgetMs: 250.9, nodeLimit: 10 })).toEqual({ timeBudgetMs: 250, nodeLimit: 10 });
    expect(() => input.planOptions({ timeBudgetMs: 0 })).toThrow(/positive/);
    expect(() => input.planOptions({ mode: 'ship-anyway' })).toThrow(/Plan mode/);
  });

  it('pins a request to a campaign and revision, accepting numeric text from an agent', () => {
    expect(input.savedTarget({ campaignId: 'racing', expectedRevision: '3' })).toEqual({ campaignId: 'racing', expectedRevision: 3 });
    for (const bad of [{}, { campaignId: '../x', expectedRevision: 1 }, { campaignId: 'ok', expectedRevision: -1 }, { campaignId: 'ok', expectedRevision: 1.5 }, { campaignId: 'ok', expectedRevision: 1, digest: 'short' }]) {
      expect(() => input.savedTarget(bad)).toThrow(/campaign/i);
    }
  });

  it('validates every field of a confirmed Jira write', () => {
    const good = { campaignId: 'racing', expectedRevision: 1, incidentRevision: 'a'.repeat(16), projectKey: 'LIV', issueTypeId: '10001', assignees: { constructor: 'acc:1' } };
    const req = input.commitRequest(good);
    expect(req.assignees['constructor']).toBe('acc:1');
    expect(req.assignees['toString']).toBeUndefined(); // no inherited members
    expect(() => input.commitRequest({ ...good, projectKey: 'LIV" OR project != "LIV' })).toThrow(/project/i);
    expect(() => input.commitRequest({ ...good, incidentRevision: 'latest' })).toThrow(/dry run/);
    expect(() => input.commitRequest({ ...good, issueTypeId: '10001; drop' })).toThrow(/work type/);
    expect(() => input.commitRequest({ ...good, assignees: { Ravi: 'not an account id!' } })).toThrow(/owner/i);
  });

  it('normalizes a work item key and limits free text', () => {
    expect(input.issueKey('  liv-5 ')).toBe('LIV-5');
    expect(() => input.issueKey('LIV-5 OR 1=1')).toThrow();
    expect(input.text('  hello  ', 3)).toBe('hel');
    expect(input.text('   ', 10)).toBeUndefined();
    expect(() => input.text({ toString: () => 'x' }, 10)).toThrow();
  });
});

describe('resolver boundary', () => {
  it('refuses a request without a signed-in user', async () => {
    const r = await call('previewIncident', { campaignId: 'racing', expectedRevision: 1 }, {});
    expect(r).toMatchObject({ ok: false, code: 'user' });
  });

  it('withholds internal error text and returns a reference instead', async () => {
    kvFailure = new Error('upstream body: {"secretField":"SECRET-BODY"}');
    const r = await call('getState', { openId: 'racing' });
    expect(r).toMatchObject({ ok: false, code: 'internal' });
    expect(r.error).not.toContain('SECRET-BODY');
    expect(r.error).toMatch(/Reference [0-9a-f]{12}/);
  });

  it('reports a permission failure without echoing the Jira response body', async () => {
    jiraStatus = 403;
    jiraBody = { errorMessages: ['LEAKED project name'] };
    const r = await call('listProjects');
    expect(r).toMatchObject({ ok: false, code: 'permission' });
    expect(r.error).not.toContain('LEAKED');
    expect(r.error).toContain('HTTP 403');
  });

  it('rejects a malformed Jira write before any storage or Jira call', async () => {
    const r = await call('commitIncident', { campaignId: 'racing', expectedRevision: 1, incidentRevision: 'a'.repeat(16), projectKey: 'liv"', issueTypeId: '10001' });
    expect(r).toMatchObject({ ok: false, code: 'user' });
    expect(jiraCalls).toEqual([]);
  });

  it('rejects unusable plan options on preview and evidence', async () => {
    for (const name of ['previewIncident', 'evidence']) {
      const r = await call(name, { campaignId: 'racing', expectedRevision: 1, planOptions: { costs: { slip: -5 } } });
      expect(r).toMatchObject({ ok: false, code: 'user' });
    }
    expect(jiraCalls).toEqual([]);
  });

  it('requires a signed-in user and a valid project for the assignee search', async () => {
    expect(await call('assignable', { projectKey: 'LIV', query: 'ra' }, {})).toMatchObject({ ok: false, code: 'user' });
    expect(await call('assignable', { projectKey: 'LIV&expand=all', query: 'ra' })).toMatchObject({ ok: false, code: 'user' });
    expect(jiraCalls).toEqual([]);
    jiraBody = [];
    expect(await call('assignable', { projectKey: 'LIV', query: 'ra' })).toMatchObject({ ok: true });
    expect(jiraCalls).toHaveLength(1);
  });

  it('requires a valid key and a pinned revision to read linked work', async () => {
    expect(await call('refreshGraph', { issueKey: 'not a key', campaignId: 'racing', expectedRevision: 1, digest: 'a'.repeat(64) })).toMatchObject({ ok: false, code: 'user' });
    expect(await call('refreshGraph', { issueKey: 'LIV-1', campaignId: 'racing', expectedRevision: 1 })).toMatchObject({ ok: false, code: 'user' });
  });
});

describe('release gate validator entry point', () => {
  it('refuses when the work item cannot be identified', async () => {
    expect(await entry.releaseGateValidator({})).toMatchObject({ result: false });
    expect(await entry.releaseGateValidator({ issue: { key: 'LIV-1 OR 1=1' } })).toMatchObject({ result: false });
  });

  it('fails closed on an internal error without echoing it into Jira', async () => {
    kvFailure = new Error('storage exploded: SECRET-DETAIL');
    const r = await entry.releaseGateValidator({ issue: { key: 'LIV-5' }, user: { accountId: 'acc-1' }, context: { cloudId: 'cloud-1' } });
    expect(r.result).toBe(false);
    expect(r.errorMessage).not.toContain('SECRET-DETAIL');
    expect(r.errorMessage).toMatch(/stays blocked/);
    expect(r.errorMessage).toMatch(/Reference [0-9a-f]{12}/);
  });
});
