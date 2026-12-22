/** Forge implementations of the ports. Jira and graph queries run as the user, except the app-owned clearance field. */
import api, { getAppContext, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { GraphUnavailableError, type GraphPort, type JiraPort, type JiraProject, type Kv, type KvWriteOptions } from './ports.ts';

/**
 * Whether a FAIL_IF_EXISTS write was refused because the key exists. @forge/kvs 2.1.4 throws
 * ForgeKvsAPIError with the server's `code` and `responseDetails.status`, but names no code for this
 * case (its sources only mention KEY_NOT_FOUND, BAD_REQUEST and similar), so the live value is
 * unverified. Duck-typed: tests mock the module without the error class.
 */
function keyExists(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown; responseDetails?: { status?: unknown } } | null;
  const code = typeof err?.code === 'string' ? err.code.toUpperCase() : '';
  const status = typeof err?.responseDetails?.status === 'number' ? err.responseDetails.status : undefined;
  // 1. A known conflict code or status.
  if (!/NOT_FOUND|NOT_EXIST/.test(code) && (/EXISTS?\b|EXISTS?_|ALREADY/.test(code) || status === 409 || status === 412)) return true;
  // 2. A known unrelated failure: never mistake it for a held key.
  if (/NOT_FOUND|NOT_EXIST|PERMISSION|DENIED|UNAUTHORI|FORBIDDEN|LIMIT|THROTTL|INTERNAL|UNAVAILABLE|TIMEOUT/.test(code)) return false;
  if (status !== undefined && ([401, 403, 404, 429].includes(status) || status >= 500)) return false;
  // 3. Anything else (no code, UNKNOWN_ERROR, BAD_REQUEST, ...): the message decides.
  const message = String(err?.message ?? '');
  return /exist/i.test(message) && !/(not|n't|never) exist/i.test(message);
}

/** The store refused the TTL option itself (a platform without TTL support). */
function ttlRefused(e: unknown): boolean {
  const err = e as { code?: unknown; message?: unknown; responseDetails?: { status?: unknown } } | null;
  return /\bttl\b/i.test(String(err?.message ?? '')) && (err?.responseDetails?.status === 400 || /BAD_REQUEST|VALIDATION/.test(String(err?.code ?? '')));
}

/** TTL is garbage collection only, so after one refusal locks are written without it. */
let ttlSupported = true;
export const _resetKvTtl = () => {
  ttlSupported = true;
};
const ttlOf = (o?: KvWriteOptions) => (ttlSupported && o?.ttlSeconds !== undefined ? { ttl: { value: Math.max(1, Math.ceil(o.ttlSeconds)), unit: 'SECONDS' as const } } : undefined);

async function withTtl(o: KvWriteOptions | undefined, write: (ttl: ReturnType<typeof ttlOf>) => Promise<void>) {
  const ttl = ttlOf(o);
  try {
    await write(ttl);
  } catch (e) {
    if (!ttl || !ttlRefused(e)) throw e;
    ttlSupported = false;
    await write(undefined);
  }
}

export const forgeKv: Kv = {
  get: (k) => kvs.get(k),
  async set(k, v, o) {
    await withTtl(o, (ttl) => (ttl ? kvs.set(k, v, ttl) : kvs.set(k, v)));
  },
  async setIfAbsent(k, v, o) {
    try {
      await withTtl(o, (ttl) => kvs.set(k, v, { keyPolicy: 'FAIL_IF_EXISTS', ...ttl }));
      return true;
    } catch (e) {
      if (keyExists(e)) return false;
      throw e;
    }
  },
  delete: (k) => kvs.delete(k),
};

/** Run `task` over `items` with at most `limit` in flight, keeping order. Stops starting work after a failure. */
async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        out[i] = await task(items[i]!);
      } catch (e) {
        failed = true;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Concurrent Jira metadata reads per listing. Keeps well clear of per-user rate limits. */
const METADATA_PARALLELISM = 6;

type IssueTypeRow = { id: string; name: string; subtask: boolean };

async function issueTypes(projectKey: string): Promise<IssueTypeRow[]> {
  const types = await json<{ issueTypes?: IssueTypeRow[]; values?: IssueTypeRow[] }>(
    await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`),
    `Read issue types for ${projectKey}`,
  );
  return (types.issueTypes ?? types.values ?? []).filter((x) => !x.subtask);
}

async function createFields(projectKey: string, t: IssueTypeRow): Promise<JiraProject['issueTypes'][number]> {
  const f = await json<{ fields?: { fieldId: string; required: boolean }[]; values?: { fieldId: string; required: boolean }[] }>(
    await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes/${t.id}`),
    `Read create fields for ${projectKey}/${t.name}`,
  );
  const fields = f.fields ?? f.values ?? [];
  return { id: t.id, name: t.name, subtask: t.subtask, fields: fields.map((x) => x.fieldId), required: fields.filter((x) => x.required).map((x) => x.fieldId) };
}

async function json<T>(res: { ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }, what: string): Promise<T> {
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const err = new Error(`${what} failed with HTTP ${res.status}${res.status === 403 ? ' (permission denied)' : ''}: ${body.slice(0, 300)}`);
    (err as Error & { status?: number }).status = res.status;
    throw err;
  }
  return (await res.json()) as T;
}

const TOKEN = /^CR-[0-9a-f]{10}$/;
const KEY = /^[A-Z][A-Z0-9_]+$/;

export const forgeJira: JiraPort = {
  async myself() {
    return json(await api.asUser().requestJira(route`/rest/api/3/myself`), 'Read current user');
  },
  async projects() {
    const page = await json<{ values: { id: string; key: string; name: string }[] }>(await api.asUser().requestJira(route`/rest/api/3/project/search?maxResults=50&action=create`), 'List projects');
    // Type lists, then every type's create fields, through one bounded pool: no sequential N+1 reads.
    const types = await mapLimit(page.values, METADATA_PARALLELISM, (p) => issueTypes(p.key));
    const pairs = page.values.flatMap((p, i) => (types[i] ?? []).map((t) => ({ p, t })));
    const fields = await mapLimit(pairs, METADATA_PARALLELISM, ({ p, t }) => createFields(p.key, t));
    return page.values.map((p) => ({ id: p.id, key: p.key, name: p.name, issueTypes: fields.filter((_, i) => pairs[i]!.p === p) }));
  },
  async project(key, issueTypeId) {
    if (!KEY.test(key) || !/^\d+$/.test(issueTypeId)) return null;
    const page = await json<{ values?: { id: string; key: string; name: string }[] }>(
      await api.asUser().requestJira(route`/rest/api/3/project/search?keys=${key}&action=create&maxResults=1`),
      `Read project ${key}`,
    );
    const p = (page.values ?? []).find((x) => x.key === key);
    if (!p) return null;
    const type = (await issueTypes(p.key)).find((t) => t.id === issueTypeId);
    return { id: p.id, key: p.key, name: p.name, issueTypes: type ? [await createFields(p.key, type)] : [] };
  },
  async issue(key) {
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${key}?fields=summary,status,assignee`);
    if (res.status === 404) return null;
    const j = await json<{ id: string; key: string; fields: { summary?: string; status?: { name: string }; assignee?: { displayName: string } } }>(res, `Read ${key}`);
    return { id: j.id, key: j.key, ...(j.fields.summary ? { summary: j.fields.summary } : {}), ...(j.fields.status ? { status: j.fields.status.name } : {}), ...(j.fields.assignee ? { assignee: j.fields.assignee.displayName } : {}) };
  },
  async searchToken(projectKey, token) {
    if (!TOKEN.test(token) || !KEY.test(projectKey)) throw new Error('Invalid search token');
    const jql = `project = "${projectKey}" AND (labels = "${token}" OR summary ~ "\\"${token}\\"")`;
    const j = await json<{ issues?: { key: string }[] }>(
      await api.asUser().requestJira(route`/rest/api/3/search/jql`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jql, fields: ['summary'], maxResults: 5 }) }),
      'Search for an earlier write',
    );
    return (j.issues ?? []).map((i) => i.key);
  },
  async create(fields) {
    return json(await api.asUser().requestJira(route`/rest/api/3/issue`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) }), 'Create work item');
  },
  async linkTypes() {
    const j = await json<{ issueLinkTypes: { id: string; name: string }[] }>(await api.asUser().requestJira(route`/rest/api/3/issueLinkType`), 'List link types');
    return j.issueLinkTypes;
  },
  async link(type, inward, outward) {
    const res = await api.asUser().requestJira(route`/rest/api/3/issueLink`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: { name: type }, inwardIssue: { key: inward }, outwardIssue: { key: outward } }) });
    if (!res.ok) throw new Error(`Link ${inward} → ${outward} failed with HTTP ${res.status}`);
  },
  async assignable(projectKey, query) {
    return json(await api.asUser().requestJira(route`/rest/api/3/user/assignable/search?project=${projectKey}&query=${query}&maxResults=10`), 'Find assignable users');
  },
  async comment(key, id) {
    if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key) || !/^\d+$/.test(id)) throw new Error('Invalid comment reference');
    const c = await json<{ id: string; created: string; author?: { displayName?: string }; body?: unknown }>(
      await api.asUser().requestJira(route`/rest/api/3/issue/${key}/comment/${id}`), 'Read comment');
    return { id: c.id, created: c.created, author: c.author?.displayName ?? 'unknown', text: adfText(c.body) };
  },
  async comments(key, max) {
    if (!/^[A-Z][A-Z0-9_]+-\d+$/.test(key)) throw new Error('Invalid work item key');
    const n = Math.max(1, Math.min(20, Math.floor(max)));
    const j = await json<{ comments?: { id: string; created: string; author?: { displayName?: string }; body?: unknown }[] }>(
      await api.asUser().requestJira(route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=${n}`),
      `Read comments on ${key}`,
    );
    return (j.comments ?? []).map((c) => ({ id: c.id, created: c.created, author: c.author?.displayName ?? 'unknown', text: adfText(c.body) }));
  },
  async setReleaseClearance(updates, siteId) {
    const fieldId = await clearanceFieldId(siteId);
    const byValue = new Map<string, number[]>();
    for (const u of updates) {
      if (!/^\d+$/.test(u.issueId)) throw new Error(`Invalid work item id ${u.issueId}`);
      byValue.set(u.value, [...(byValue.get(u.value) ?? []), Number(u.issueId)]);
    }
    if (!byValue.size) return { fieldId };
    const res = await api.asApp().requestJira(route`/rest/api/3/app/field/value?generateChangelog=false`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updates: [...byValue].map(([value, issueIds]) => ({ customField: fieldId, issueIds, value })) }),
    });
    if (!res.ok) {
      const err = new Error(`Update Release clearance failed with HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}`);
      (err as Error & { status?: number }).status = res.status;
      throw err;
    }
    return { fieldId };
  },
};

/** Plain text of an Atlassian Document Format body (or a plain string). */
export function adfText(body: unknown): string {
  if (typeof body === 'string') return body;
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (!n || typeof n !== 'object') return;
    const node = n as { type?: string; text?: string; content?: unknown[]; attrs?: { text?: string } };
    if (node.type === 'text' && typeof node.text === 'string') out.push(node.text);
    else if (node.type === 'hardBreak') out.push('\n');
    else if ((node.type === 'mention' || node.type === 'emoji') && node.attrs?.text) out.push(node.attrs.text);
    for (const c of node.content ?? []) walk(c);
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'listItem') out.push('\n');
  };
  walk(body);
  return out.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Field IDs by site. Module state outlives an invocation and the next invocation may belong to another
 * site, so nothing here is reused without the site it was read for; a call that names no site reads again.
 */
const clearanceFields = new Map<string, string>();
/** The site-specific ID of this app's "Release clearance" field (module key release-clearance). */
async function clearanceFieldId(siteId?: string): Promise<string> {
  const cached = siteId ? clearanceFields.get(siteId) : undefined;
  if (cached) return cached;
  const fields = await json<{ id: string; key?: string; name?: string; schema?: { custom?: string } }[]>(await api.asApp().requestJira(route`/rest/api/3/field`), 'List fields');
  const f = fields.find((x) => /[/:]release-clearance$/.test(x.schema?.custom ?? '') || (x.key ?? '').endsWith('__release-clearance'));
  if (!f) throw new Error('The Release clearance field is not on this site yet. Run forge install --upgrade, then retry.');
  if (siteId) clearanceFields.set(siteId, f.id);
  return f.id;
}

export const _resetFieldCache = () => {
  clearanceFields.clear();
};

/*
 * No `kinds` argument. On 22 December 2026 the live graph refused every request that had one (inline or variable,
 * one kind or two) with OperationNotSupported and answered the same request without it. The unfiltered answer also
 * holds parents and blockers and does not say which is which, so relationsOf() sorts them out with Jira.
 */
const HIERARCHY = `query cutrecall_relatedDeliveries($id: ID!, $after: String) {
  jiraWorkItemHierarchy(id: $id, first: 25, after: $after) {
    edges { node { __typename ... on JiraWorkItem { id key status { name statusCategory { key } } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

type GraphNode = { __typename?: string; id?: string; key?: string; status?: { name?: string; statusCategory?: { key?: string } } };
type GraphPage = {
  data?: { jiraWorkItemHierarchy?: {
    edges?: ({ node?: GraphNode | null } | null)[];
    pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
  } | null } | null;
  errors?: unknown[];
};

/**
 * Upstream error text with identifiers removed, on one line and capped, so it can be logged and shown.
 * GraphQL type and field names survive; ARIs, site and account IDs, emails, URLs and token-like runs do not.
 */
export function redactGraphText(value: unknown, max = 180): string {
  const text = (typeof value === 'string' ? value : '')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\bBearer\s+\S+/gi, '[token]')
    .replace(/https?:\/\/[^\s"'<>)\]]+/gi, '[url]')
    .replace(/\bari:cloud:([a-z0-9.-]+):[^:\s"'/]*:([a-z0-9-]+)\/[^\s"'`,;)\]}]+/gi, '[$1 $2 ARI]')
    .replace(/\bari:[^\s"'`,;)\]}]+/gi, '[ARI]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, '[email]')
    .replace(/\b(?:\d{5,7}:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]')
    .replace(/\b[0-9a-f]{24}\b/gi, '[id]')
    .replace(/(?<![\w+/=-])(?=[\w+/=-]*\d)[\w+/=-]{32,}(?![\w+/=-])/g, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Error categories this app will repeat. Anything else is reported as "unclassified". */
const GRAPH_LABELS = new Set([
  'InvalidSyntax', 'ValidationError', 'DataFetchingException', 'NullValueInNonNullableField', 'OperationNotSupported', 'ExecutionAborted',
  'BAD_REQUEST', 'BAD_USER_INPUT', 'GRAPHQL_VALIDATION_FAILED', 'GRAPHQL_PARSE_FAILED', 'UNAUTHENTICATED', 'UNAUTHORIZED', 'FORBIDDEN',
  'NOT_FOUND', 'TIMEOUT', 'RATE_LIMITED', 'SERVICE_UNAVAILABLE', 'INTERNAL_ERROR', 'INTERNAL_SERVER_ERROR',
]);
/** Field names of the hierarchy query itself: the only path segments worth repeating. */
const GRAPH_FIELDS = new Set(['jiraWorkItemHierarchy', 'edges', 'node', 'id', 'key', 'status', 'name', 'statusCategory', 'pageInfo', 'hasNextPage', 'endCursor']);

export type GraphErrorSummary = { classification: string; path?: string; messageLength: number; message?: string; label?: string };

/**
 * The first few GraphQL errors. By default this is fail-closed: a category from a fixed list, a path made of this
 * query's own field names, and the length of the message. Upstream message text can quote names, issue keys or
 * field values that no pattern recognises, so it is included (redacted) only when `verbatim` is set.
 */
export function summarizeGraphErrors(errors: unknown, verbatim = false, limit = 3): GraphErrorSummary[] {
  if (!Array.isArray(errors)) return [];
  return errors.slice(0, limit).map((e) => {
    const err = (e && typeof e === 'object' ? e : {}) as { message?: unknown; path?: unknown; extensions?: unknown };
    const ext = (err.extensions && typeof err.extensions === 'object' ? err.extensions : {}) as Record<string, unknown>;
    const labels = [ext.classification, ext.errorType, ext.code, ext.statusCode].filter((v) => typeof v === 'string' || typeof v === 'number').map(String);
    const known = labels.find((v) => GRAPH_LABELS.has(v) || /^[1-5]\d\d$/.test(v));
    const path = Array.isArray(err.path)
      ? err.path.slice(0, 8).map((p) => (typeof p === 'number' && Number.isInteger(p) ? String(p) : typeof p === 'string' && GRAPH_FIELDS.has(p) ? p : '?')).join('.')
      : '';
    return {
      classification: known ?? 'unclassified',
      ...(path ? { path } : {}),
      messageLength: typeof err.message === 'string' ? err.message.length : 0,
      ...(verbatim ? { message: redactGraphText(err.message) || 'no message', ...(labels[0] && !known ? { label: redactGraphText(labels[0], 48) } : {}) } : {}),
    };
  });
}

/** Only a development deployment may log upstream text. Unknown, staging and production all count as closed. */
function developmentDeployment(): boolean {
  try {
    return getAppContext().environmentType === 'DEVELOPMENT';
  } catch {
    return false;
  }
}

async function hierarchyPage(id: string, after: string | null) {
  let res: Awaited<ReturnType<ReturnType<typeof api.asUser>['requestTeamworkGraph']>>;
  try {
    res = await api.asUser().requestTeamworkGraph(HIERARCHY, { id, ...(after === null ? {} : { after }) }, 'cutrecall_relatedDeliveries');
  } catch {
    throw new GraphUnavailableError('Teamwork Graph did not answer');
  }
  // Developer log. Never the requested ARI (it names the site and the work item), and upstream text only on a
  // development deployment: production logs hold other sites' data and get the fixed categories alone.
  const log = (level: 'error' | 'warn', outcome: string, errors: unknown, status?: number) =>
    console[level]('cutrecall graph hierarchy', JSON.stringify({
      outcome, operation: 'cutrecall_relatedDeliveries', paged: after !== null, ...(status === undefined ? {} : { status }),
      errorCount: Array.isArray(errors) ? errors.length : 0, errors: summarizeGraphErrors(errors, developmentDeployment()),
    }));
  if (!res.ok) {
    let body: GraphPage | null = null;
    try {
      body = (await res.json()) as GraphPage | null;
    } catch { /* not JSON: the status is the evidence */ }
    log('error', 'http failure', body?.errors, res.status);
    throw new GraphUnavailableError(`Teamwork Graph returned HTTP ${res.status}${res.status === 403 ? ' (permission denied)' : ''}`, res.status);
  }
  let raw: GraphPage;
  try {
    raw = (await res.json()) as GraphPage;
  } catch {
    throw new GraphUnavailableError('Teamwork Graph returned invalid JSON');
  }
  const h = raw?.data?.jiraWorkItemHierarchy;
  if (!h || !Array.isArray(h.edges)) {
    const shape = !raw || typeof raw !== 'object' ? 'unexpected response' : raw.data == null ? 'no data' : h == null ? 'null hierarchy field' : 'no edges list';
    const all = Array.isArray(raw?.errors) ? raw.errors : [];
    log('error', shape, all);
    if (all.some((e) => /not permitted|forbidden/i.test(String((e as { message?: unknown } | null)?.message)))) throw new GraphUnavailableError('User is not permitted to query Teamwork Graph');
    // Shown to the viewer and to Rovo, so fixed words only: the shape of the answer and a category from GRAPH_LABELS.
    // A bare "no hierarchy" could not tell a rejected query from a missing item. The text itself is in the development log.
    const first = summarizeGraphErrors(all)[0];
    const detail = first ? `${all.length} error${all.length === 1 ? '' : 's'}, first ${first.classification}` : 'no error reported';
    throw new GraphUnavailableError(`Teamwork Graph returned no hierarchy (${shape}; ${detail})`);
  }
  if (Array.isArray(raw.errors) && raw.errors.length) log('warn', 'partial answer', raw.errors);
  return { edges: h.edges, pageInfo: h.pageInfo, errors: Array.isArray(raw.errors) ? raw.errors : [] };
}

type Relation = 'PARENT' | 'CHILD' | 'LINKED' | 'BLOCKS' | 'BLOCKED_BY';
type LinkedIssue = { key?: string };
type IssueRelations = { fields?: {
  parent?: LinkedIssue | null;
  subtasks?: LinkedIssue[];
  issuelinks?: { type?: { name?: string; outward?: string }; outwardIssue?: LinkedIssue; inwardIssue?: LinkedIssue }[];
} };

/**
 * How Jira relates each of these work items to the root, read as the same user. A key with no entry is unconfirmed:
 * the link may have just been removed, or this viewer may not see it. Throws when Jira does not answer, because
 * guessing would let a blocker or a parent into the campaign.
 */
async function relationsOf(ari: string, keys: readonly string[]): Promise<Map<string, Set<Relation>>> {
  const id = /:issue\/(\d+)$/.exec(ari)?.[1];
  if (!id) throw new GraphUnavailableError('The campaign work item ID is not usable');
  const read = async <T>(request: () => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>): Promise<T> => {
    let status: number | undefined;
    try {
      const res = await request();
      status = res.status;
      const body = res.ok ? await res.json() : null;
      if (body && typeof body === 'object') return body as T;
    } catch { /* reported below in fixed words */ }
    console.error('cutrecall graph relations', JSON.stringify({ outcome: 'jira read failed', ...(status === undefined ? {} : { status }) }));
    throw new GraphUnavailableError(`Jira could not confirm how the related work items are connected${status === undefined || status < 400 ? '' : ` (HTTP ${status})`}`, status !== undefined && status >= 400 ? status : undefined);
  };
  const found = new Map<string, Set<Relation>>();
  const add = (issue: LinkedIssue | null | undefined, relation: Relation) => {
    if (issue?.key) found.set(issue.key, (found.get(issue.key) ?? new Set<Relation>()).add(relation));
  };
  const { fields } = await read<IssueRelations>(() => api.asUser().requestJira(route`/rest/api/3/issue/${id}?fields=parent,subtasks,issuelinks`));
  add(fields?.parent, 'PARENT');
  for (const child of fields?.subtasks ?? []) add(child, 'CHILD');
  for (const link of fields?.issuelinks ?? []) {
    const blocks = /^blocks$/i.test(link.type?.name ?? '') || /^blocks$/i.test(link.type?.outward ?? '');
    add(link.outwardIssue, blocks ? 'BLOCKS' : 'LINKED');
    add(link.inwardIssue, blocks ? 'BLOCKED_BY' : 'LINKED');
  }
  // Children of an epic are not in `subtasks`. Ask only when something is still unexplained; one page is enough,
  // since the graph read is itself capped at 100 items and anything left over stays unconfirmed.
  if (keys.some((k) => !found.has(k))) {
    const page = await read<{ issues?: LinkedIssue[] }>(() => api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jql: `parent = ${id}`, fields: ['key', 'parent'], maxResults: 100 }),
    }));
    for (const child of page.issues ?? []) add(child, 'CHILD');
  }
  return found;
}

export const forgeGraph: GraphPort = {
  async echo() {
    const res = await api.asUser().requestTeamworkGraph(`query cutrecall_echo { echo(myString: "cutrecall") }`);
    const raw = await res.json();
    return { ok: res.ok && (raw as { data?: { echo?: string } })?.data?.echo === 'cutrecall', raw };
  },
  async hierarchy(ari, kinds) {
    const items = new Map<string, import('./ports.ts').GraphAnswer['items'][number]>();
    const cursors = new Set<string>();
    const keysById = new Map<string, string>();
    const errors: string[] = [];
    let after: string | null = null;
    let pages = 0;
    // Bound the invocation. Never use a partial response as evidence that an issue disappeared.
    for (;;) {
      const page = await hierarchyPage(ari, after);
      pages++;
      if (page.errors.length) errors.push('Some graph fields could not be read.');
      for (const edge of page.edges) {
        const n = edge?.node;
        if (n?.__typename !== 'JiraWorkItem' || !n.key || !n.id) {
          errors.push('An item was hidden or unreadable.');
          continue;
        }
        const item = {
          ari: n.id, key: n.key,
          ...(n.status?.name ? { status: n.status.name } : {}),
          ...(n.status?.statusCategory?.key ? { statusCategory: n.status.statusCategory.key } : {}),
        };
        const earlier = items.get(n.key);
        if (!item.statusCategory || !item.status) errors.push('A work item status was incomplete.');
        if ((keysById.has(item.ari) && keysById.get(item.ari) !== item.key) ||
            (earlier && (earlier.ari !== item.ari || earlier.statusCategory !== item.statusCategory || earlier.status !== item.status))) {
          errors.push('A work item changed between pages.');
        }
        keysById.set(item.ari, item.key);
        items.set(n.key, item);
      }
      if (page.pageInfo?.hasNextPage === false) break;
      const cursor = page.pageInfo?.endCursor;
      if (!page.pageInfo?.hasNextPage || !cursor || cursors.has(cursor) || pages >= 4) {
        errors.push('Pagination was incomplete.');
        break;
      }
      cursors.add(cursor);
      after = cursor;
    }
    const wanted: typeof items = new Map();
    if (items.size) {
      const relations = await relationsOf(ari, [...items.keys()]);
      for (const [key, item] of items) {
        const known = relations.get(key);
        if (!known) errors.push('A related work item could not be confirmed in Jira.');
        else if (kinds.some((k) => known.has(k as Relation))) wanted.set(key, item);
      }
    }
    return { items: [...wanted.values()], raw: { pages }, pages, errors: [...new Set(errors)], truncated: errors.length > 0 };
  },
};
