/**
 * Contract tests for backend/confluence.ts with @forge/api mocked. They check the request path, the
 * parsing of a Confluence REST v2 page and the mapping of refusals. They do not prove that the live
 * platform, the scope or a cross-product installation behave this way.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
let responder: (path: string) => { status: number; body: unknown } | Error = () => ({ status: 200, body: {} });

vi.mock('@forge/api', () => {
  const route = (strings: TemplateStringsArray, ...vals: unknown[]) => strings.reduce((s, x, i) => s + x + (i < vals.length ? encodeURIComponent(String(vals[i])) : ''), '');
  const asUser = () => ({
    requestConfluence: async (path: string) => {
      calls.push(path);
      const r = responder(path);
      if (r instanceof Error) throw r;
      const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
      return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => JSON.parse(text), text: async () => text };
    },
  });
  return { default: { asUser }, asUser, route };
});
vi.mock('@forge/kvs', () => ({ kvs: { get: async () => undefined, set: async () => undefined, delete: async () => undefined } }));

const { forgeConfluence } = await import('../../backend/confluence.ts');

const SECRET = 'Restricted: sponsor fee 4.2 million';
const adf = { type: 'doc', version: 1, content: [
  { type: 'heading', content: [{ type: 'text', text: 'Livery policy' }] },
  { type: 'paragraph', content: [{ type: 'text', text: 'Hold the new livery until 18:00 IST' }, { type: 'text', text: ' on 20 December.' }] },
] };
const page = (over: Record<string, unknown> = {}) => ({
  id: '101', status: 'current', title: 'Livery policy', spaceId: '9',
  version: { number: 3, createdAt: '2026-12-19T09:00:00.000Z' },
  body: { atlas_doc_format: { representation: 'atlas_doc_format', value: JSON.stringify(adf) } },
  _links: { webui: '/spaces/LEG/pages/101/Livery+policy', base: 'https://example.atlassian.net/wiki' },
  ...over,
});

beforeEach(() => {
  calls.length = 0;
  responder = () => ({ status: 200, body: page() });
});

describe('forgeConfluence.page', () => {
  it('reads one page as the user through REST v2 with an ADF body', async () => {
    const r = await forgeConfluence.page('101');
    expect(calls).toEqual(['/wiki/api/v2/pages/101?body-format=atlas_doc_format']);
    expect(r).toEqual({ state: 'ok', page: {
      id: '101', title: 'Livery policy', version: 3, lastModified: '2026-12-19T09:00:00.000Z',
      text: 'Livery policy\nHold the new livery until 18:00 IST on 20 December.',
      link: 'https://example.atlassian.net/wiki/spaces/LEG/pages/101/Livery+policy',
    } });
  });

  it('asks for a previous published version and checks it is the one returned', async () => {
    responder = () => ({ status: 200, body: page({ status: 'historical', version: { number: 2, createdAt: '2026-12-01T00:00:00Z' } }) });
    expect((await forgeConfluence.page('101', 2)).state).toBe('ok');
    expect(calls).toEqual(['/wiki/api/v2/pages/101?body-format=atlas_doc_format&version=2']);
    expect(await forgeConfluence.page('101', 5)).toEqual({ state: 'unavailable' });
  });

  it('maps 401, 403 and 404 to not accessible without echoing the response body', async () => {
    for (const status of [401, 403, 404]) {
      responder = () => ({ status, body: { message: SECRET } });
      const r = await forgeConfluence.page('101');
      expect(r).toEqual({ state: 'not-accessible' });
      expect(JSON.stringify(r)).not.toContain('sponsor');
    }
  });

  it('treats a scope mismatch or a refused call as not connected, and 5xx as unavailable', async () => {
    responder = () => ({ status: 401, body: { code: 401, message: 'Unauthorized; scope does not match' } });
    expect(await forgeConfluence.page('101')).toEqual({ state: 'not-connected' });
    responder = () => new Error('permission-scope-required: read:page:confluence');
    expect(await forgeConfluence.page('101')).toEqual({ state: 'not-connected' });
    responder = () => ({ status: 503, body: SECRET });
    expect(await forgeConfluence.page('101')).toEqual({ state: 'unavailable' });
  });

  it('rejects malformed answers and unsafe input before or after the call', async () => {
    expect(await forgeConfluence.page('../../rest/api/3/myself')).toEqual({ state: 'not-accessible' });
    expect(await forgeConfluence.page('101', 0)).toEqual({ state: 'not-accessible' });
    expect(calls).toEqual([]);
    responder = () => ({ status: 200, body: page({ body: { atlas_doc_format: { value: '{not json' } } }) });
    expect(await forgeConfluence.page('101')).toEqual({ state: 'unavailable' });
    responder = () => ({ status: 200, body: page({ id: '999' }) });
    expect(await forgeConfluence.page('101')).toEqual({ state: 'unavailable' });
    responder = () => ({ status: 200, body: page({ status: 'trashed' }) });
    expect(await forgeConfluence.page('101')).toEqual({ state: 'not-accessible' });
    responder = () => ({ status: 200, body: page({ _links: { webui: '/x', base: 'javascript:alert(1)' } }) });
    const r = await forgeConfluence.page('101');
    expect(r.state === 'ok' && r.page.link).toBeUndefined();
  });
});
