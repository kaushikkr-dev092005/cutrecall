/**
 * Forge implementation of the ConfluencePort. Reads one page as the signed-in user through
 * GET /wiki/api/v2/pages/{id} (Confluence REST v2, scope read:page:confluence), with the body as
 * Atlassian Document Format. The manifest does not request that scope today, so on a Jira-only
 * installation every read degrades to "not connected". Response bodies are never returned or logged.
 *
 * Contract-tested with @forge/api mocked; unverified on a live site.
 */
import api, { route } from '@forge/api';
import { adfText } from './forge.ts';
import type { ConfluencePort, ConfluenceRead } from './ports.ts';

const ID = /^\d{1,20}$/;

type PageJson = {
  id?: string | number;
  status?: string;
  title?: string;
  version?: { number?: number; createdAt?: string };
  body?: { atlas_doc_format?: { value?: string } };
  _links?: { webui?: string; base?: string };
};

function webLink(links: PageJson['_links']): string | undefined {
  const base = links?.base;
  const webui = links?.webui;
  if (!webui || !base || !/^https:\/\/[^\s/]+(\/[^\s]*)?$/.test(base) || !webui.startsWith('/')) return undefined;
  const url = base.replace(/\/$/, '') + webui;
  return /^https:\/\/[^\s"'<>]+$/.test(url) ? url : undefined;
}

export const forgeConfluence: ConfluencePort = {
  async page(id, version) {
    if (!ID.test(id) || (version !== undefined && (!Number.isSafeInteger(version) || version < 1))) return { state: 'not-accessible' };
    let res: Awaited<ReturnType<ReturnType<typeof api.asUser>['requestConfluence']>>;
    try {
      res = await api.asUser().requestConfluence(version === undefined
        ? route`/wiki/api/v2/pages/${id}?body-format=atlas_doc_format`
        : route`/wiki/api/v2/pages/${id}?body-format=atlas_doc_format&version=${version}`);
    } catch {
      // The runtime refuses the call when the app lacks the scope or Confluence is not on the site.
      return { state: 'not-connected' };
    }
    if (res.status === 401) {
      // A scope mismatch means the installation is not connected; anything else is the user's access.
      const body = await res.text().catch(() => '');
      return /scope/i.test(body) ? { state: 'not-connected' } : { state: 'not-accessible' };
    }
    if (res.status === 403 || res.status === 404) return { state: 'not-accessible' };
    if (!res.ok) return { state: 'unavailable' };
    let j: PageJson;
    let doc: unknown;
    try {
      j = (await res.json()) as PageJson;
      const raw = j.body?.atlas_doc_format?.value;
      doc = typeof raw === 'string' ? JSON.parse(raw) : undefined;
    } catch {
      return { state: 'unavailable' };
    }
    const n = j.version?.number;
    if (String(j.id) !== id || typeof n !== 'number' || !Number.isSafeInteger(n) || doc === undefined) return { state: 'unavailable' };
    if (j.status !== undefined && j.status !== 'current' && j.status !== 'historical') return { state: 'not-accessible' };
    if (version !== undefined && n !== version) return { state: 'unavailable' };
    const link = webLink(j._links);
    const out: ConfluenceRead = {
      state: 'ok',
      page: { id, title: String(j.title ?? ''), version: n, lastModified: String(j.version?.createdAt ?? ''), text: adfText(doc), ...(link ? { link } : {}) },
    };
    return out;
  },
};
