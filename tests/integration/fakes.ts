import { GraphUnavailableError, type Ctx, type GraphPort, type JiraPort, type JiraProject, type Kv, type KvWriteOptions } from '../../backend/ports.ts';

/**
 * In-memory store. A write with a TTL records it in `ttls`; a write without one clears it (as an
 * overwrite does in Forge KVS). Entries only expire when a store clock is given, so tests of the
 * service's own lock ageing never depend on the store deleting anything.
 */
export class MemKv implements Kv {
  readonly map = new Map<string, unknown>();
  /** TTL in seconds requested by the last write of each key. */
  readonly ttls = new Map<string, number>();
  private readonly expiresAt = new Map<string, number>();
  clock: (() => number) | undefined;
  constructor(clock?: () => number) {
    this.clock = clock;
  }
  private live(k: string) {
    const at = this.expiresAt.get(k);
    if (at !== undefined && this.clock && this.clock() >= at) {
      this.map.delete(k);
      this.ttls.delete(k);
      this.expiresAt.delete(k);
    }
    return this.map.has(k);
  }
  private write(k: string, v: unknown, o?: KvWriteOptions) {
    this.map.set(k, structuredClone(v));
    if (o?.ttlSeconds !== undefined) {
      this.ttls.set(k, o.ttlSeconds);
      this.expiresAt.set(k, (this.clock?.() ?? 0) + o.ttlSeconds * 1000);
    } else {
      this.ttls.delete(k);
      this.expiresAt.delete(k);
    }
  }
  async get<T>(k: string) {
    if (!this.live(k)) return undefined;
    const v = this.map.get(k);
    return v === undefined ? undefined : (structuredClone(v) as T);
  }
  async set<T>(k: string, v: T, o?: KvWriteOptions) {
    this.write(k, v, o);
  }
  async setIfAbsent<T>(k: string, v: T, o?: KvWriteOptions) {
    if (this.live(k)) return false;
    this.write(k, v, o);
    return true;
  }
  async delete(k: string) {
    this.map.delete(k);
    this.ttls.delete(k);
    this.expiresAt.delete(k);
  }
}

export interface FakeIssue {
  id: string;
  key: string;
  fields: Record<string, unknown>;
}

/** In-memory Jira with failure injection. Contract test only; proves nothing about the live platform. */
export class FakeJira implements JiraPort {
  issues: FakeIssue[] = [];
  links: { type: string; inward: string; outward: string }[] = [];
  creates = 0;
  /** Throw after the issue is created, simulating a timeout whose write succeeded. */
  timeoutAfterCreate = new Set<number>();
  failCreate = new Set<number>();
  /** Search lags behind writes by this many calls (eventual consistency). */
  searchLag = 0;
  private searchCalls = 0;
  denyProjects = false;
  readonly projectMeta: JiraProject;
  /** Calls to the full project listing; a commit must use project() instead. */
  projectsCalls = 0;
  constructor(project: JiraProject = { id: '1', key: 'LIV', name: 'Livery test', issueTypes: [{ id: '10001', name: 'Task', subtask: false, fields: ['summary', 'description', 'labels', 'assignee'], required: ['summary', 'project', 'issuetype'] }] }) {
    this.projectMeta = project;
  }
  async myself() {
    return { accountId: 'acc-1', displayName: 'Tester' };
  }
  async projects() {
    this.projectsCalls++;
    if (this.denyProjects) return [];
    return [this.projectMeta];
  }
  async project(key: string, issueTypeId: string) {
    if (this.denyProjects || key !== this.projectMeta.key) return null;
    return { ...this.projectMeta, issueTypes: this.projectMeta.issueTypes.filter((t) => t.id === issueTypeId) };
  }
  async issue(key: string) {
    const i = this.issues.find((x) => x.key === key);
    return i ? { id: i.id, key: i.key, summary: String(i.fields['summary'] ?? '') } : key.startsWith('LIV-') && Number(key.slice(4)) < 100 ? { id: String(1000 + Number(key.slice(4))), key } : null;
  }
  async searchToken(_p: string, token: string) {
    if (this.searchCalls++ < this.searchLag) return [];
    return this.issues.filter((i) => String(i.fields['summary']).includes(token) || ((i.fields['labels'] as string[]) ?? []).includes(token)).map((i) => i.key);
  }
  async create(fields: Record<string, unknown>) {
    const n = ++this.creates;
    if (this.failCreate.has(n)) throw Object.assign(new Error('HTTP 400 rejected before creation'), { status: 400 });
    const issue = { id: String(5000 + this.issues.length), key: `LIV-${100 + this.issues.length}`, fields };
    this.issues.push(issue);
    if (this.timeoutAfterCreate.has(n)) throw new Error('network timeout after request was sent');
    return { id: issue.id, key: issue.key };
  }
  async linkTypes() {
    return [{ id: '1', name: 'Relates' }];
  }
  async link(type: string, inward: string, outward: string) {
    this.links.push({ type, inward, outward });
  }
  async assignable(): Promise<{ accountId: string; displayName: string }[]> {
    return [];
  }
  /** Comments per work item key, newest first. */
  commentsByKey = new Map<string, { id: string; author: string; created: string; text: string }[]>();
  async comment(key: string, id: string) {
    const comment = this.commentsByKey.get(key)?.find(x => x.id === id);
    if (!comment) throw new Error('Comment unavailable');
    return comment;
  }
  async comments(key: string, max: number) {
    return (this.commentsByKey.get(key) ?? []).slice(0, max);
  }
  /** Release clearance writes, in order. */
  clearance: { issueId: string; value: string }[] = [];
  clearanceMissing = false;
  async setReleaseClearance(updates: readonly { issueId: string; value: string }[]) {
    if (this.clearanceMissing) throw new Error('The Release clearance field is not on this site yet. Run forge install --upgrade, then retry.');
    this.clearance.push(...updates);
    return { fieldId: 'customfield_10100' };
  }
}

export class FakeGraph implements GraphPort {
  items: { ari: string; key: string; summary?: string; status?: string; statusCategory?: string }[] = [];
  /** When set, the next hierarchy calls fail as an unavailable graph would. */
  down: string | null = null;
  truncated = false;
  async echo() {
    return { ok: true, raw: { data: { echo: 'cutrecall' } } };
  }
  async hierarchy() {
    if (this.down) throw new GraphUnavailableError(this.down, 503);
    return { items: this.items, raw: {}, errors: [], truncated: this.truncated };
  }
}

export const ctx = (accountId = 'acc-1'): Ctx => ({ accountId, cloudId: 'cloud-1', installation: 'inst-1', now: () => '2026-12-20T10:00:00Z', correlationId: 'corr-1' });
