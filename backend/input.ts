/**
 * Validation of resolver and action payloads. Everything a browser, a Rovo model or a Jira event
 * hands to a Forge function is untrusted: these helpers turn it into typed values or refuse it with
 * a message that is safe to show.
 */
import type { CostModel, PlanOptions } from '../packages/engine/src/index.ts';
import { UserError } from './ports.ts';

export const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
export const PROJECT_KEY = /^[A-Z][A-Z0-9_]{1,31}$/;
export const CAMPAIGN_ID = /^[A-Za-z0-9_.-]{1,64}$/;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const INCIDENT_REVISION = /^[0-9a-f]{16}$/;
const NUMERIC_ID = /^\d{1,20}$/;

/** The solver's own defaults are the ceiling: a caller may ask for less work, never for more. */
export const MAX_TIME_BUDGET_MS = 2_000;
export const MAX_NODE_LIMIT = 200_000;
const MAX_LIST = 500;
const MAX_COST = 1_000_000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function stringList(v: unknown, what: string): string[] {
  if (!Array.isArray(v) || v.length > MAX_LIST || v.some((x) => typeof x !== 'string' || x.length === 0 || x.length > 300)) {
    throw new UserError(`${what} must be a list of at most ${MAX_LIST} short text values.`);
  }
  return v as string[];
}

const COST_KEYS = ['sharedEdit', 'substitute', 'slip', 'trim', 'reschedule', 'reExport', 'review', 'maxSlipFrames'] as const satisfies readonly (keyof CostModel)[];

function costs(v: unknown): Partial<CostModel> {
  if (!isRecord(v)) throw new UserError('Effort weights must be an object.');
  const out: Partial<Record<keyof CostModel, number>> = {};
  for (const key of COST_KEYS) {
    if (!Object.hasOwn(v, key) || v[key] === undefined) continue;
    const n = v[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > MAX_COST) throw new UserError(`Effort weight ${key} must be a number from 0 to ${MAX_COST}.`);
    if (key === 'maxSlipFrames' && !Number.isInteger(n)) throw new UserError('maxSlipFrames must be a whole number of frames.');
    out[key] = n;
  }
  return out;
}

function bounded(v: unknown, what: string, max: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new UserError(`${what} must be a positive number.`);
  return Math.min(Math.floor(v), max);
}

/**
 * Repair plan options from the workbench. Unknown keys are dropped, weights must be non-negative
 * (the exact solver's bound is only valid then) and the search budget can only be lowered, so a
 * payload cannot make one invocation run until the platform kills it.
 */
export function planOptions(raw: unknown): PlanOptions {
  if (raw === undefined || raw === null) return {};
  if (!isRecord(raw)) throw new UserError('Plan options must be an object.');
  const mode = raw['mode'];
  if (mode !== undefined && mode !== 'preserve-launch' && mode !== 'allow-rescheduling') throw new UserError('Plan mode must be preserve-launch or allow-rescheduling.');
  const method = raw['method'];
  if (method !== undefined && method !== 'auto' && method !== 'exact' && method !== 'greedy') throw new UserError('Plan method must be auto, exact or greedy.');
  return {
    ...(mode ? { mode } : {}),
    ...(method ? { method } : {}),
    ...(raw['costs'] !== undefined ? { costs: costs(raw['costs']) } : {}),
    ...(raw['locked'] !== undefined ? { locked: stringList(raw['locked'], 'Locked deliveries') } : {}),
    ...(raw['excluded'] !== undefined ? { excluded: stringList(raw['excluded'], 'Excluded repairs') } : {}),
    ...(raw['timeBudgetMs'] !== undefined ? { timeBudgetMs: bounded(raw['timeBudgetMs'], 'Time budget', MAX_TIME_BUDGET_MS) } : {}),
    ...(raw['nodeLimit'] !== undefined ? { nodeLimit: bounded(raw['nodeLimit'], 'Node limit', MAX_NODE_LIMIT) } : {}),
  };
}

export function issueKey(raw: unknown, message = 'Enter a work item key such as LIV-1'): string {
  const key = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
  if (key.length > 64 || !ISSUE_KEY.test(key)) throw new UserError(message);
  return key;
}

export function projectKey(raw: unknown): string {
  if (typeof raw !== 'string' || !PROJECT_KEY.test(raw)) throw new UserError('Choose a Jira project.');
  return raw;
}

/** Free text from a person or a model: a string, trimmed, with a hard length limit. */
export function text(raw: unknown, max: number): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') throw new UserError('Expected text.');
  const t = raw.trim();
  return t ? t.slice(0, max) : undefined;
}

export interface SavedTargetInput {
  campaignId: string;
  expectedRevision: number;
  digest?: string;
}

/** The campaign a request is pinned to. Rovo passes numbers as text, so numeric text is accepted. */
export function savedTarget(raw: unknown): SavedTargetInput {
  const p = isRecord(raw) ? raw : {};
  const campaignId = p['campaignId'];
  const revision = typeof p['expectedRevision'] === 'string' && /^\d{1,9}$/.test(p['expectedRevision']) ? Number(p['expectedRevision']) : p['expectedRevision'];
  if (typeof campaignId !== 'string' || !CAMPAIGN_ID.test(campaignId) || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
    throw new UserError('Supply the campaign ID and saved revision shown in CutRecall.');
  }
  const digest = p['digest'];
  if (digest !== undefined && (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest))) throw new UserError('The campaign digest is not valid. Reload the campaign.');
  return { campaignId, expectedRevision: revision, ...(typeof digest === 'string' ? { digest } : {}) };
}

export interface CommitRequest extends SavedTargetInput {
  incidentRevision: string;
  projectKey: string;
  issueTypeId: string;
  planOptions: PlanOptions;
  assignees: Record<string, string>;
}

/** The confirmed "Create Jira work" request. Nothing here is forwarded to Jira without a check. */
export function commitRequest(raw: unknown): CommitRequest {
  const p = isRecord(raw) ? raw : {};
  const target = savedTarget(p);
  const incidentRevision = p['incidentRevision'];
  if (typeof incidentRevision !== 'string' || !INCIDENT_REVISION.test(incidentRevision)) throw new UserError('Run the server dry run again before confirming.');
  const issueTypeId = p['issueTypeId'];
  if (typeof issueTypeId !== 'string' || !NUMERIC_ID.test(issueTypeId)) throw new UserError('Choose a work type.');
  const assignees: Record<string, string> = Object.create(null) as Record<string, string>;
  if (p['assignees'] !== undefined) {
    if (!isRecord(p['assignees'])) throw new UserError('Owners must map a name to a Jira account.');
    const entries = Object.entries(p['assignees']);
    if (entries.length > 200) throw new UserError('Too many owners in one request.');
    for (const [name, account] of entries) {
      if (name.length > 200 || typeof account !== 'string' || !ACCOUNT_ID.test(account)) throw new UserError('An owner is not mapped to a valid Jira account.');
      assignees[name] = account;
    }
  }
  return { ...target, incidentRevision, projectKey: projectKey(p['projectKey']), issueTypeId, planOptions: planOptions(p['planOptions']), assignees };
}

/** Short random reference for logs and for the message shown when an internal error is withheld. */
export function correlationId(): string {
  return globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 12);
}
