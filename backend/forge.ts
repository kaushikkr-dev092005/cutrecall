/** Forge implementations of the ports. All Jira and Teamwork Graph calls run as the current user. */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { GraphUnavailableError, type GraphPort, type JiraPort, type JiraProject, type Kv } from './ports.ts';

export const forgeKv: Kv = {
  get: (k) => kvs.get(k),
  set: (k, v) => kvs.set(k, v),
  async setIfAbsent(k, v) {
    try {
      await kvs.set(k, v, { keyPolicy: 'FAIL_IF_EXISTS' });
      return true;
    } catch (e) {
      if (/exist/i.test(String((e as Error).message))) return false;
      throw e;
    }
  },
  delete: (k) => kvs.delete(k),
};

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
    const out: JiraProject[] = [];
    for (const p of page.values) {
      const types = await json<{ issueTypes?: { id: string; name: string; subtask: boolean }[]; values?: { id: string; name: string; subtask: boolean }[] }>(
        await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${p.key}/issuetypes`),
        `Read issue types for ${p.key}`,
      );
      const list = types.issueTypes ?? types.values ?? [];
      const issueTypes = [];
      for (const t of list.filter((x) => !x.subtask)) {
        const f = await json<{ fields?: { fieldId: string; required: boolean }[]; values?: { fieldId: string; required: boolean }[] }>(
          await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${p.key}/issuetypes/${t.id}`),
          `Read create fields for ${p.key}/${t.name}`,
        );
        const fields = f.fields ?? f.values ?? [];
        issueTypes.push({ id: t.id, name: t.name, subtask: t.subtask, fields: fields.map((x) => x.fieldId), required: fields.filter((x) => x.required).map((x) => x.fieldId) });
      }
      out.push({ ...p, issueTypes });
    }
    return out;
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
};

const HIERARCHY = `query cutrecall_relatedDeliveries($id: ID!, $kinds: [JiraWorkItemHierarchyKind!]) {
  jiraWorkItemHierarchy(id: $id, kinds: $kinds, first: 25) {
    edges { node { __typename ... on JiraWorkItem { id key summary status { name } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

export const forgeGraph: GraphPort = {
  async echo() {
    const res = await api.asUser().requestTeamworkGraph(`query cutrecall_echo { echo(myString: "cutrecall") }`);
    const raw = await res.json();
    return { ok: (raw as { data?: { echo?: string } })?.data?.echo === 'cutrecall', raw };
  },
  async hierarchy(ari, kinds) {
    let res: Awaited<ReturnType<ReturnType<typeof api.asUser>['requestTeamworkGraph']>>;
    try {
      res = await api.asUser().requestTeamworkGraph(HIERARCHY, { id: ari, kinds }, 'cutrecall_relatedDeliveries');
    } catch (e) {
      throw new GraphUnavailableError(`Teamwork Graph did not answer: ${(e as Error).message}`);
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new GraphUnavailableError(`Teamwork Graph query failed with HTTP ${res.status}${res.status === 403 ? ' (permission denied)' : ''}: ${body.slice(0, 300)}`, res.status);
    }
    let raw: { data?: { jiraWorkItemHierarchy?: { edges?: { node?: { __typename?: string; id?: string; key?: string; summary?: string; status?: { name?: string } } }[]; pageInfo?: { hasNextPage?: boolean } } | null } | null; errors?: unknown[] };
    try {
      raw = (await res.json()) as typeof raw;
    } catch (e) {
      throw new GraphUnavailableError(`Teamwork Graph returned a response that is not JSON: ${(e as Error).message}`);
    }
    const errors = Array.isArray(raw?.errors) ? raw.errors : [];
    const h = raw?.data?.jiraWorkItemHierarchy;
    if (!h) {
      const first = (errors[0] as { message?: string } | undefined)?.message;
      throw new GraphUnavailableError(`Teamwork Graph returned no hierarchy${first ? `: ${first}` : ''}`);
    }
    const edges = h.edges ?? [];
    const items = edges
      .map((e) => e.node)
      .filter((n): n is NonNullable<typeof n> => !!n && n.__typename === 'JiraWorkItem' && !!n.key && !!n.id)
      .map((n) => ({ ari: n.id!, key: n.key!, ...(n.summary ? { summary: n.summary } : {}), ...(n.status?.name ? { status: n.status.name } : {}) }));
    return { items, raw, errors, truncated: h.pageInfo?.hasNextPage === true };
  },
};
