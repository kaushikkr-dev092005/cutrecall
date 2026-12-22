/**
 * Storage and Jira write reliability: locks left by a killed function, link contention, the audit
 * sequence under concurrency, project validation cost and the commit time budget. In-memory fakes only.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as svc from '../../backend/service.ts';
import { ConflictError, type Ctx, type Kv } from '../../backend/ports.ts';
import { loadSample, setRestrictionSpan, verifyChain, type SampleBundle, type LedgerEntry } from '../../packages/engine/src/index.ts';
import { FakeGraph, FakeJira, MemKv, ctx } from './fakes.ts';

const bundle = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', '..', 'static', 'workbench', 'public', 'samples', 'racing.json'), 'utf8')) as SampleBundle;
const sample = () => setRestrictionSpan(loadSample(bundle).campaign, 'embargo-7', 240, 253);
const ID = bundle.id;
const T0 = Date.parse('2026-12-20T10:00:00Z');
/** A context whose clock reads `ms` after T0. */
const at = (ms: number, accountId = 'acc-1'): Ctx => ({ ...ctx(accountId), now: () => new Date(T0 + ms).toISOString(), correlationId: `corr-${ms}` });

type Op = 'get' | 'set' | 'setIfAbsent' | 'delete';
/**
 * A store view whose function is killed at a chosen point: after `when` matches an operation (and,
 * for a lock, after it succeeds), every later call never settles, so no catch or finally block runs.
 */
function killedAfter(kv: MemKv, when: (op: Op, key: string, value?: unknown) => 'before' | 'after' | false) {
  let dead = false;
  let died: () => void = () => {};
  const killed = new Promise<void>((r) => { died = r; });
  const hang = () => new Promise<never>(() => {});
  const wrap = <A extends unknown[], R>(op: Op, fn: (key: string, ...rest: A) => Promise<R>) => async (key: string, ...rest: A): Promise<R> => {
    if (dead) return hang();
    const point = when(op, key, rest[0]);
    if (point === 'before') { dead = true; died(); return hang(); }
    const out = await fn(key, ...rest);
    if (point === 'after' && (op !== 'setIfAbsent' || out === true)) { dead = true; died(); }
    return out;
  };
  const view: Kv = {
    get: wrap('get', (k) => kv.get(k)) as Kv['get'],
    set: wrap('set', (k, v: unknown, o?: { ttlSeconds?: number }) => kv.set(k, v, o)) as Kv['set'],
    setIfAbsent: wrap('setIfAbsent', (k, v: unknown, o?: { ttlSeconds?: number }) => kv.setIfAbsent(k, v, o)) as Kv['setIfAbsent'],
    delete: wrap('delete', (k) => kv.delete(k)),
  };
  return { view, killed };
}

async function saved(kv = new MemKv(), jira = new FakeJira()) {
  const deps = { kv, jira, graph: new FakeGraph() };
  const s = await svc.saveCampaign(deps, at(0), sample(), null, 'load sample');
  return { deps, kv, jira, revision: s.revision };
}

async function commit(deps: svc.Deps, c: Ctx, revision: number, opts: Parameters<typeof svc.commitIncident>[3] = { sleep: async () => {} }) {
  const p = await svc.previewIncident(deps, c, { campaignId: ID, expectedRevision: revision });
  return svc.commitIncident(deps, c, { campaignId: ID, expectedRevision: revision, incidentRevision: p.proposal.incidentRevision, projectKey: 'LIV', issueTypeId: '10001' }, opts);
}

const tokens = (jira: FakeJira) => jira.issues.map((i) => String(i.fields['summary']).match(/CR-[0-9a-f]{10}/)![0]);

describe('locks left by a killed function expire', () => {
  it('a save killed after taking the revision lock blocks only for the lock lifetime', async () => {
    const { kv } = await saved();
    const crash = killedAfter(kv, (op, key) => op === 'setIfAbsent' && key === `campaign:${ID}:r2:lock` ? 'after' : false);
    void svc.saveCampaign({ kv: crash.view }, at(1_000), sample(), 1, 'killed edit');
    await crash.killed;
    expect(kv.map.has(`campaign:${ID}:r2:lock`)).toBe(true);
    expect((await svc.currentCampaign({ kv }))?.revision).toBe(1);
    await expect(svc.saveCampaign({ kv }, at(30_000), sample(), 1, 'edit')).rejects.toThrow(ConflictError);
    const next = await svc.saveCampaign({ kv }, at(200_000), sample(), 1, 'edit');
    expect(next.revision).toBe(2);
    expect((await svc.currentCampaign({ kv }))?.revision).toBe(2);
    expect(verifyChain(await svc.auditTrail({ kv }, ID)).ok).toBe(true);
  });

  it('asks the store to expire every lock it takes', async () => {
    const { kv } = await saved();
    expect(kv.ttls.get(`campaign:${ID}:r1:lock`)).toBeGreaterThanOrEqual(60);
  });

  it('never takes over a stale revision lock once the head reached that revision', async () => {
    const { kv } = await saved();
    await svc.saveCampaign({ kv }, at(1_000), sample(), 1, 'edit'); // head is now r2; its lock stays
    const chunk = await kv.get(`campaign:${ID}:r2:c0`);
    // A writer that read head r1 before that commit arrives long after the r2 lock went stale.
    let first = true;
    const late: Kv = Object.assign(Object.create(kv) as MemKv, {
      get: async <T,>(k: string) => {
        if (k === `campaign:${ID}:head` && first) { first = false; return { ...(await kv.get<Record<string, unknown>>(k))!, revision: 1 } as T; }
        return kv.get<T>(k);
      },
    });
    const changed = setRestrictionSpan(sample(), 'embargo-7', 240, 254);
    await expect(svc.saveCampaign({ kv: late }, at(500_000), changed, 1, 'late edit')).rejects.toThrow(ConflictError);
    expect(await kv.get(`campaign:${ID}:r2:c0`)).toEqual(chunk);
    expect((await svc.currentCampaign({ kv }))?.revision).toBe(2);
  });

  it('two live writers still cannot both commit a revision, fresh or after takeover', async () => {
    const { kv } = await saved();
    const live = await Promise.allSettled([
      svc.saveCampaign({ kv }, at(1_000), sample(), 1, 'a'),
      svc.saveCampaign({ kv }, at(1_000), sample(), 1, 'b'),
    ]);
    expect(live.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

    // Both find the same stale r3 lock left by a killed save and race to take it over.
    const crash = killedAfter(kv, (op, key) => op === 'setIfAbsent' && key === `campaign:${ID}:r3:lock` ? 'after' : false);
    void svc.saveCampaign({ kv: crash.view }, at(2_000), sample(), 2, 'killed');
    await crash.killed;
    const takers = await Promise.allSettled([
      svc.saveCampaign({ kv }, at(300_000), sample(), 2, 'c'),
      svc.saveCampaign({ kv }, at(300_000), sample(), 2, 'd'),
    ]);
    expect(takers.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await svc.currentCampaign({ kv }))?.revision).toBe(3);
  });

  it('an item whose commit was killed holding its ledger lock is retried after the lifetime, without duplicates', async () => {
    const { deps, kv, jira, revision } = await saved();
    const crash = killedAfter(kv, (op, key) => op === 'setIfAbsent' && /^ledger:.*:lock$/.test(key) ? 'after' : false);
    void commit({ ...deps, kv: crash.view }, at(1_000), revision);
    await crash.killed;
    const blocked = await commit(deps, at(30_000), revision);
    expect(blocked.results[0]).toMatchObject({ outcome: 'manual', detail: expect.stringMatching(/another commit/) });
    const resumed = await commit(deps, at(200_000), revision);
    expect(resumed.results[0]!.outcome).toBe('created');
    expect(resumed.results.slice(1).every((r) => r.outcome === 'skipped')).toBe(true);
    expect(new Set(tokens(jira)).size).toBe(9);
    expect(jira.issues).toHaveLength(9);
  });

  it('a commit killed after Jira created the item adopts it on takeover instead of creating it again', async () => {
    const { deps, kv, jira, revision } = await saved();
    const crash = killedAfter(kv, (op, key, value) => op === 'set' && key.startsWith('ledger:') && (value as LedgerEntry)?.state === 'created' ? 'before' : false);
    void commit({ ...deps, kv: crash.view }, at(1_000), revision);
    await crash.killed;
    expect(jira.issues).toHaveLength(1);
    const resumed = await commit(deps, at(200_000), revision);
    expect(resumed.results[0]!.outcome).toBe('adopted');
    expect(jira.issues).toHaveLength(9);
    expect(new Set(tokens(jira)).size).toBe(9);
  });

  it('a mapping save killed holding the mappings lock blocks only for the lifetime', async () => {
    const { kv } = await saved();
    const crash = killedAfter(kv, (op, key) => op === 'setIfAbsent' && key === `mappings:${ID}:lock` ? 'after' : false);
    void svc.setMapping({ kv: crash.view }, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' }, undefined, at(1_000));
    await crash.killed;
    await expect(svc.setMapping({ kv }, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' }, undefined, at(30_000))).rejects.toThrow(/Another mapping/);
    const list = await svc.setMapping({ kv }, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' }, undefined, at(200_000));
    expect(list).toEqual([{ issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' }]);
    expect(kv.map.has(`mappings:${ID}:lock`)).toBe(false);
  });

  it('clears a lock written by an earlier version that recorded no time, once it has been seen for the lifetime', async () => {
    const { kv } = await saved();
    await kv.set(`mappings:${ID}:lock`, true);
    await expect(svc.setMapping({ kv }, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' }, undefined, at(1_000))).rejects.toThrow(/Another mapping/);
    await expect(svc.setMapping({ kv }, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' }, undefined, at(30_000))).rejects.toThrow(/Another mapping/);
    expect(await svc.setMapping({ kv }, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' }, undefined, at(200_000))).toHaveLength(1);
  });

  it('still clears such a lock when the attempts are further apart than the store expiry of lock keys', async () => {
    let storeNow = T0;
    const { kv } = await saved(new MemKv(() => storeNow));
    await kv.set(`mappings:${ID}:lock`, true);
    storeNow = T0 + 1_000;
    await expect(svc.setMapping({ kv }, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' }, undefined, at(1_000))).rejects.toThrow(/Another mapping/);
    storeNow = T0 + 3_600_000;
    expect(await svc.setMapping({ kv }, ID, { issueKey: 'LIV-1', deliveryId: 'launch', source: 'manual' }, undefined, at(3_600_000))).toHaveLength(1);
  });

  it('the in-memory store models TTL expiry when given a clock', async () => {
    let now = 0;
    const kv = new MemKv(() => now);
    expect(await kv.setIfAbsent('k', 1, { ttlSeconds: 5 })).toBe(true);
    expect(await kv.setIfAbsent('k', 2, { ttlSeconds: 5 })).toBe(false);
    now = 5_000;
    expect(await kv.get('k')).toBeUndefined();
    expect(await kv.setIfAbsent('k', 3)).toBe(true);
    now = 1e9;
    expect(await kv.get('k')).toBe(3);
  });
});

describe('links', () => {
  it('reports a link another commit is writing instead of dropping it', async () => {
    const { deps, kv, jira, revision } = await saved();
    const first = await commit(deps, at(0), revision);
    const pair = first.links[0]!;
    await kv.delete(`link:${pair.from}:${pair.to}`);
    await kv.set(`link:${pair.from}:${pair.to}:lock`, { by: 'other', at: new Date(T0 + 10_000).toISOString(), token: 'other' });
    const linksBefore = jira.links.length;
    const again = await commit(deps, at(20_000), revision);
    expect(again.links).toContainEqual({ from: pair.from, to: pair.to, outcome: 'retry', detail: expect.stringMatching(/another commit/i) });
    expect(jira.links.length).toBe(linksBefore);
  });
});

describe('audit sequence', () => {
  it('keeps every event and a valid chain under many concurrent writers', async () => {
    const kv = new MemKv();
    const n = 25;
    await Promise.all(Array.from({ length: n }, (_, i) => svc.audit({ kv }, at(i), 'camp', `action-${i}`, 's', '', '')));
    const trail = await svc.auditTrail({ kv }, 'camp');
    expect(trail).toHaveLength(n);
    expect(new Set(trail.map((e) => e.action)).size).toBe(n);
    expect(trail.map((e) => e.seq)).toEqual(Array.from({ length: n }, (_, i) => i + 1));
    expect(verifyChain(trail).ok).toBe(true);
  });

  it('reads past a sequence counter that lags behind the events', async () => {
    const kv = new MemKv();
    for (let i = 0; i < 3; i++) await svc.audit({ kv }, at(i), 'camp', `a${i}`, 's', '', '');
    await kv.set('audit:camp:seq', 1);
    expect(await svc.auditTrail({ kv }, 'camp')).toHaveLength(3);
    await svc.audit({ kv }, at(9), 'camp', 'a3', 's', '', '');
    const trail = await svc.auditTrail({ kv }, 'camp');
    expect(trail.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(verifyChain(trail).ok).toBe(true);
  });
});

describe('commit cost and time budget', () => {
  it('validates the destination with one project lookup, never the full project listing', async () => {
    const { deps, jira, revision } = await saved();
    await commit(deps, at(0), revision);
    expect(jira.projectsCalls).toBe(0);
  });

  it('bounds the total wait for unconfirmed items and stays inside the function time limit', async () => {
    const { deps, jira, revision } = await saved();
    for (let i = 1; i <= 9; i++) jira.timeoutAfterCreate.add(i);
    await commit(deps, at(0), revision);
    const created = jira.creates;
    jira.searchLag = 1e9; // indexing never catches up during this run
    let clock = 0;
    let slept = 0;
    const search = jira.searchToken.bind(jira);
    jira.searchToken = async (p, t) => { clock += 300; return search(p, t); };
    const out = await commit(deps, at(1_000), revision, { sleep: async (ms) => { slept += ms; clock += ms; }, clock: () => clock });
    expect(slept).toBeLessThanOrEqual(10_000);
    expect(clock).toBeLessThan(20_000);
    expect(out.results.every((r) => r.outcome === 'manual' || r.outcome === 'retry')).toBe(true);
    expect(jira.creates).toBe(created);
  });

  it('stops starting new creates when the budget is nearly spent and reports them for retry', async () => {
    const { deps, kv, jira, revision } = await saved();
    for (let i = 1; i <= 9; i++) jira.failCreate.add(i);
    await commit(deps, at(0), revision);
    expect(jira.issues).toHaveLength(0);
    let clock = 0;
    const create = jira.create.bind(jira);
    jira.create = async (f) => { clock += 4_000; return create(f); };
    const out = await commit(deps, at(1_000), revision, { sleep: async (ms) => { clock += ms; }, clock: () => clock });
    expect(clock).toBeLessThan(25_000);
    const retry = out.results.filter((r) => r.outcome === 'retry');
    expect(retry.length).toBeGreaterThan(0);
    expect(retry.every((r) => /commit again/i.test(r.detail))).toBe(true);
    expect(out.results.filter((r) => r.outcome === 'created')).toHaveLength(9 - retry.length);
    expect([...kv.map.keys()].filter((k) => k.endsWith(':lock') && k.startsWith('ledger:'))).toEqual([]);
    jira.create = create;
    const rest = await commit(deps, at(2_000), revision);
    expect(rest.results.filter((r) => r.outcome === 'created')).toHaveLength(retry.length);
    expect(jira.issues).toHaveLength(9);
    expect(new Set(tokens(jira)).size).toBe(9);
  });
});
