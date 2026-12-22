/** Interfaces the service depends on. Forge implementations live in forge.ts; tests use fakes. */

export interface KvWriteOptions {
  /**
   * Ask the store to delete the key after this many seconds. Expiry is approximate and lazy, so callers
   * must never rely on it for correctness: locks judge their own age from the time they record.
   */
  readonly ttlSeconds?: number;
}

export interface Kv {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T, options?: KvWriteOptions): Promise<void>;
  /** Resolves false if the key already exists. */
  setIfAbsent<T>(key: string, value: T, options?: KvWriteOptions): Promise<boolean>;
  delete(key: string): Promise<void>;
}

export interface JiraIssueRef {
  readonly id: string;
  readonly key: string;
  readonly summary?: string;
  readonly status?: string;
  readonly assignee?: string;
}

export interface JiraProject {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly issueTypes: readonly { readonly id: string; readonly name: string; readonly subtask: boolean; readonly fields: readonly string[]; readonly required: readonly string[] }[];
}

export interface JiraPort {
  myself(): Promise<{ accountId: string; displayName: string }>;
  projects(): Promise<JiraProject[]>;
  /**
   * One project the user can create work in, with `issueTypes` holding only `issueTypeId` and its create
   * fields (empty when that type is not available there). Null when the project is not visible for create.
   */
  project(key: string, issueTypeId: string): Promise<JiraProject | null>;
  issue(key: string): Promise<JiraIssueRef | null>;
  searchToken(projectKey: string, token: string): Promise<string[]>;
  create(fields: Record<string, unknown>): Promise<{ id: string; key: string }>;
  linkTypes(): Promise<{ id: string; name: string }[]>;
  link(type: string, inward: string, outward: string): Promise<void>;
  assignable(projectKey: string, query: string): Promise<{ accountId: string; displayName: string }[]>;
  /** Latest comments on a work item as plain text, newest first. Runs as the user. */
  comments(key: string, max: number): Promise<JiraComment[]>;
  comment(key: string, id: string): Promise<JiraComment>;
  /** Write CutRecall's own read-only "Release clearance" field. Runs as the app, which owns the field. */
  /** `siteId` (the cloud ID) scopes any cached field lookup; the field ID differs on every site. */
  setReleaseClearance(updates: readonly { issueId: string; value: string }[], siteId?: string): Promise<{ fieldId: string }>;
}

export interface JiraComment {
  readonly id: string;
  readonly author: string;
  readonly created: string;
  readonly text: string;
}

export interface GraphPort {
  /** Echo query proving the Teamwork Graph endpoint answers for this user. */
  echo(): Promise<{ ok: boolean; raw: unknown }>;
  /** Work items the graph relates to one work item ARI, narrowed to `kinds` with Jira. Throws GraphUnavailableError when either gave no answer. */
  hierarchy(ari: string, kinds: readonly string[]): Promise<GraphAnswer>;
}

export interface GraphAnswer {
  readonly items: { ari: string; key: string; summary?: string; status?: string; statusCategory?: string }[];
  readonly pages?: number;
  readonly raw: unknown;
  readonly errors: unknown[];
  /** At least one page was incomplete. Do not infer a missing link. */
  readonly truncated: boolean;
}

/** The integration did not answer (HTTP failure, network error or a GraphQL response without data). */
export class GraphUnavailableError extends Error {
  readonly code = 'unavailable';
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    if (status !== undefined) this.status = status;
  }
}

/** One Confluence page as the signed-in user can read it. `text` is plain text of the body. */
export interface ConfluencePage {
  readonly id: string;
  readonly title: string;
  readonly version: number;
  readonly lastModified: string;
  readonly text: string;
  /** Absolute https web link, when Confluence returned one. */
  readonly link?: string;
}

/**
 * Result of reading a page. Never carries a response body for a refusal: a page the user cannot
 * read is reported as not accessible and nothing else.
 */
export type ConfluenceRead =
  | { readonly state: 'ok'; readonly page: ConfluencePage }
  | { readonly state: 'not-accessible' }
  | { readonly state: 'not-connected' }
  | { readonly state: 'unavailable' };

export interface ConfluencePort {
  /** Read one page (optionally a previous published version) as the signed-in user. */
  page(id: string, version?: number): Promise<ConfluenceRead>;
}

export interface Ctx {
  readonly accountId: string;
  readonly cloudId: string;
  readonly installation: string;
  readonly now: () => string;
  readonly correlationId: string;
}

export class ConflictError extends Error {
  readonly code = 'conflict';
}

export class UserError extends Error {
  readonly code = 'user';
}
