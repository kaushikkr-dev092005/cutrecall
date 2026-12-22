import type { ConfluencePage, ConfluencePort, ConfluenceRead } from '../../backend/ports.ts';

/**
 * In-memory Confluence with page versions and access changes. Contract test only; it proves nothing
 * about the live platform, the scope or a cross-product installation.
 */
export class FakeConfluence implements ConfluencePort {
  /** Page id -> published versions, oldest first. */
  readonly pages = new Map<string, Omit<ConfluencePage, 'id' | 'version'>[]>();
  /** Pages the signed-in user can no longer read. */
  readonly denied = new Set<string>();
  /** Simulates an installation without the Confluence scope. */
  connected = true;
  down = false;
  readonly calls: { id: string; version?: number }[] = [];

  publish(id: string, title: string, text: string, at = '2026-12-19T09:00:00Z'): number {
    const list = this.pages.get(id) ?? [];
    list.push({ title, text, lastModified: at, link: `https://example.atlassian.net/wiki/spaces/LEG/pages/${id}` });
    this.pages.set(id, list);
    return list.length;
  }

  async page(id: string, version?: number): Promise<ConfluenceRead> {
    this.calls.push(version === undefined ? { id } : { id, version });
    if (!this.connected) return { state: 'not-connected' };
    if (this.down) return { state: 'unavailable' };
    const list = this.pages.get(id);
    if (!list || this.denied.has(id)) return { state: 'not-accessible' };
    const n = version ?? list.length;
    const v = list[n - 1];
    if (!v) return { state: 'not-accessible' };
    return { state: 'ok', page: { id, version: n, ...v } };
  }
}
