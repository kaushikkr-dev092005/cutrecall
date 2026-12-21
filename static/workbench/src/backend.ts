/**
 * Backend adapter. Inside Jira it calls Forge resolvers through @forge/bridge. Outside Jira it is a
 * clearly labeled local preview: browser storage only, and every Atlassian integration is disconnected.
 */
import type { GraphReview } from '../../../backend/service.ts';
import type { BindResult, PolicyCheckResult } from '../../../backend/policy.ts';
import { campaignDigest, type Campaign } from '@cutrecall/engine';

export type Integration = 'verified' | 'unverified' | 'disconnected' | 'failed';
export type Out<T> = { ok: true; data: T } | { ok: false; error: string; code: string };

type SaveResult = { revision: number; digest: string; graphReadAt?: string; clearance?: { error?: string }; approvals?: Campaign['approvals'] };

export interface Backend {
  readonly kind: 'forge' | 'local';
  context(): Promise<{ moduleKey?: string; issueKey?: string; siteUrl?: string }>;
  getState(openId?: string): Promise<Out<{ campaign: Campaign; revision: number; digest: string } | null>>;
  save(campaign: Campaign, expectedRevision: number | null, action: string, graphReview?: GraphReview): Promise<Out<SaveResult>>;
  call<T>(fn: string, payload?: Record<string, unknown>): Promise<Out<T>>;
}

/** A resolver answer is trusted only when it has the Out shape. Anything else becomes a plain failure. */
export function normalizeOut<T>(raw: unknown): Out<T> {
  if (raw && typeof raw === 'object' && typeof (raw as { ok?: unknown }).ok === 'boolean') {
    const r = raw as { ok: boolean; error?: unknown; code?: unknown };
    if (r.ok) return raw as Out<T>;
    return { ok: false, error: typeof r.error === 'string' && r.error ? r.error : 'The request failed.', code: typeof r.code === 'string' && r.code ? r.code : 'internal' };
  }
  return { ok: false, error: 'The server returned an unexpected response.', code: 'internal' };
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
    try {
      const { invoke } = await this.bridge;
      return normalizeOut<T>(await invoke(fn, payload));
    } catch (e) {
      return { ok: false, error: (e as Error)?.message || 'The request could not be sent.', code: 'unavailable' };
    }
  }
  getState(openId?: string) {
    return this.call<{ campaign: Campaign; revision: number; digest: string } | null>('getState', { openId });
  }
  save(campaign: Campaign, expectedRevision: number | null, action: string, graphReview?: GraphReview) {
    return this.call<SaveResult>('saveCampaign', { campaign, expectedRevision, action, graphReview });
  }
}

const KEY = 'cutrecall.local.v1';

type ProjectState = { campaign: Campaign; revision: number; digest: string };

function decodeProject(raw: string | null): ProjectState | null {
  if (!raw) return null;
  const saved = JSON.parse(raw) as ProjectState;
  if (saved.campaign.schema !== 'cutrecall.campaign/1' || !Number.isSafeInteger(saved.revision) || campaignDigest(saved.campaign) !== saved.digest) {
    throw new Error('Saved project failed the integrity check.');
  }
  return saved;
}

// Serialize the read, revision check and write across same-origin tabs.
function withProjectLock<T>(operation: () => T): Promise<T> {
  return navigator.locks ? navigator.locks.request(KEY, operation) : Promise.resolve(operation());
}

class LocalBackend implements Backend {
  readonly kind = 'local' as const;
  async context() {
    const q = new URLSearchParams(location.search);
    return q.get('issue') ? { moduleKey: 'cutrecall-issue-panel', issueKey: q.get('issue')! } : {};
  }
  async getState(openId?: string): Promise<Out<ProjectState | null>> {
    try {
      return await withProjectLock(() => {
        const current = decodeProject(localStorage.getItem(KEY));
        if (!openId || current?.campaign.id === openId) return { ok: true as const, data: current };
        const next = decodeProject(localStorage.getItem(KEY + '.' + openId));
        if (next) {
          if (current) localStorage.setItem(KEY + '.' + current.campaign.id, JSON.stringify(current));
          localStorage.setItem(KEY, JSON.stringify(next));
        }
        return { ok: true as const, data: next };
      });
    } catch {
      return { ok: false, error: 'Cannot read saved projects. Check browser storage and reload.', code: 'unavailable' };
    }
  }
  async save(campaign: Campaign, expectedRevision: number | null, _action: string): Promise<Out<SaveResult>> {
    try {
      return await withProjectLock<Out<{ revision: number; digest: string }>>(() => {
        const current = decodeProject(localStorage.getItem(KEY));
        const switching = current && current.campaign.id !== campaign.id;
        if (switching && (expectedRevision !== null || localStorage.getItem(KEY + '.' + campaign.id))) {
          return { ok: false, error: 'Another tab changed the active project. Reload to see it.', code: 'conflict' };
        }
        const rev = switching ? 0 : current?.revision ?? 0;
        if ((expectedRevision ?? 0) !== rev) return { ok: false, error: `Campaign changed: you edited revision ${expectedRevision ?? 0}, current is ${rev}.`, code: 'conflict' };
        const digest = campaignDigest(campaign);
        if (switching) localStorage.setItem(KEY + '.' + current.campaign.id, JSON.stringify(current));
        localStorage.setItem(KEY, JSON.stringify({ campaign, revision: rev + 1, digest }));
        return { ok: true, data: { revision: rev + 1, digest } };
      });
    } catch {
      return { ok: false, error: 'Could not save this revision. Check browser storage and try again.', code: 'user' };
    }
  }
  async call<T>(fn: string): Promise<Out<T>> {
    return { ok: false, error: `${fn}: not available in the local preview. Install CutRecall in Jira to connect.`, code: 'unavailable' };
  }
}

export const backend: Backend = isForge() ? new ForgeBackend() : new LocalBackend();

/* Policy sources bound to Confluence (R04). The local preview never reaches Confluence. */
type Pinned = { campaignId?: string; expectedRevision?: number; digest?: string };
const CONFLUENCE_LOCAL: Out<never> = { ok: false, error: 'Confluence not connected: the local preview has no Atlassian connection.', code: 'disconnected' };

export function bindPolicySource(target: Pinned, input: { restrictionId: string; pageId: string; passage: string }): Promise<Out<BindResult>> {
  return backend.kind === 'local' ? Promise.resolve(CONFLUENCE_LOCAL) : backend.call<BindResult>('bindPolicySource', { ...target, ...input });
}

export function checkPolicySources(target: Pinned): Promise<Out<PolicyCheckResult>> {
  return backend.kind === 'local' ? Promise.resolve(CONFLUENCE_LOCAL) : backend.call<PolicyCheckResult>('checkPolicySources', { ...target });
}

/** SHA-256 of a local file computed in the browser. The file never leaves the device. */
export async function hashFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const d = await crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** File names can contain ids and labels from imported data. Keep only characters that are safe on every system. */
export function safeFileName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'download';
}

export function download(name: string, text: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(name);
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
