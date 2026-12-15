/**
 * Backend adapter. Inside Jira it calls Forge resolvers through @forge/bridge. Outside Jira it is a
 * clearly labeled local preview: browser storage only, and every Atlassian integration is disconnected.
 */
import type { Campaign } from '@cutrecall/engine';

export type Integration = 'verified' | 'unverified' | 'disconnected' | 'failed';
export type Out<T> = { ok: true; data: T } | { ok: false; error: string; code: string };

export interface Backend {
  readonly kind: 'forge' | 'local';
  context(): Promise<{ moduleKey?: string; issueKey?: string; siteUrl?: string }>;
  getState(): Promise<Out<{ campaign: Campaign; revision: number; digest: string } | null>>;
  save(campaign: Campaign, expectedRevision: number | null, action: string): Promise<Out<{ revision: number; digest: string }>>;
  call<T>(fn: string, payload?: Record<string, unknown>): Promise<Out<T>>;
}

const isForge = (): boolean => typeof window !== 'undefined' && !!(window as unknown as { __bridge?: unknown }).__bridge;

class ForgeBackend implements Backend {
  readonly kind = 'forge' as const;
  private bridge = import('@forge/bridge');
  async context() {
    const { view } = await this.bridge;
    const c = (await view.getContext()) as { moduleKey?: string; siteUrl?: string; extension?: { issue?: { key?: string } } };
    try {
      await view.theme.enable();
    } catch {
      /* theming optional */
    }
    return { ...(c.moduleKey ? { moduleKey: c.moduleKey } : {}), ...(c.extension?.issue?.key ? { issueKey: c.extension.issue.key } : {}), ...(c.siteUrl ? { siteUrl: c.siteUrl } : {}) };
  }
  async call<T>(fn: string, payload: Record<string, unknown> = {}): Promise<Out<T>> {
    const { invoke } = await this.bridge;
    try {
      return (await invoke(fn, payload)) as Out<T>;
    } catch (e) {
      return { ok: false, error: (e as Error).message, code: 'unavailable' };
    }
  }
  getState() {
    return this.call<{ campaign: Campaign; revision: number; digest: string } | null>('getState');
  }
  save(campaign: Campaign, expectedRevision: number | null, action: string) {
    return this.call<{ revision: number; digest: string }>('saveCampaign', { campaign, expectedRevision, action });
  }
}

const KEY = 'cutrecall.local.v1';

class LocalBackend implements Backend {
  readonly kind = 'local' as const;
  async context() {
    const q = new URLSearchParams(location.search);
    return q.get('issue') ? { moduleKey: 'cutrecall-issue-panel', issueKey: q.get('issue')! } : {};
  }
  async getState(): Promise<Out<{ campaign: Campaign; revision: number; digest: string } | null>> {
    try {
      const raw = localStorage.getItem(KEY);
      return { ok: true, data: raw ? JSON.parse(raw) : null };
    } catch {
      return { ok: true, data: null };
    }
  }
  async save(campaign: Campaign, expectedRevision: number | null, _action: string): Promise<Out<{ revision: number; digest: string }>> {
    const cur = await this.getState();
    const rev = cur.ok && cur.data ? cur.data.revision : 0;
    if (expectedRevision !== null && expectedRevision !== rev) return { ok: false, error: `Campaign changed: you edited revision ${expectedRevision}, current is ${rev}.`, code: 'conflict' };
    const { campaignDigest } = await import('@cutrecall/engine');
    const digest = campaignDigest(campaign);
    try {
      localStorage.setItem(KEY, JSON.stringify({ campaign, revision: rev + 1, digest }));
    } catch {
      return { ok: false, error: 'Browser storage is full; the local preview could not save.', code: 'user' };
    }
    return { ok: true, data: { revision: rev + 1, digest } };
  }
  async call<T>(fn: string): Promise<Out<T>> {
    return { ok: false, error: `${fn}: not available in the local preview. Install CutRecall in Jira to connect.`, code: 'unavailable' };
  }
}

export const backend: Backend = isForge() ? new ForgeBackend() : new LocalBackend();

/** SHA-256 of a local file computed in the browser. The file never leaves the device. */
export async function hashFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const d = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function download(name: string, text: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
