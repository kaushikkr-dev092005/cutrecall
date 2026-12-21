/**
 * Leased locks on the key-value store. A Forge function killed at its time limit never runs its
 * catch/finally blocks, so a plain set-if-absent lock would stay forever. Each lock records who took
 * it and when; once older than its lifetime it may be taken over. The store has no compare-and-swap,
 * so a takeover first claims a marker keyed by the stale lock: only one contender can claim it.
 */
import { digestOf } from '../packages/engine/src/index.ts';
import type { Kv } from './ports.ts';

/** Comfortably above the 25 s Forge function limit: a live holder always finishes or dies first. */
export const LOCK_LIFETIME_MS = 90_000;
/** Store-side expiry for lock keys and takeover markers. Garbage collection only; never relied on. */
export const LOCK_STORE_TTL_SECONDS = 600;

export interface LockRecord {
  readonly by: string;
  readonly at: string;
  readonly token: string;
  readonly correlationId?: string;
}

export interface LockOwner {
  readonly now: () => string;
  readonly accountId?: string;
  readonly correlationId?: string;
}

export interface HeldLock {
  readonly key: string;
  readonly token: string;
  /** True when this lock replaced one whose holder stopped without releasing it. */
  readonly tookOver: boolean;
}

const ttl = { ttlSeconds: LOCK_STORE_TTL_SECONDS };
let counter = 0;

function newToken(owner: LockOwner) {
  counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
  return digestOf([owner.correlationId ?? '', owner.accountId ?? '', owner.now(), counter, Math.random()]).slice(0, 24);
}

/** Identity of whatever is stored at a lock key, including values written by earlier versions. */
const identity = (held: unknown) => {
  const token = (held as Partial<LockRecord> | null)?.token;
  return typeof token === 'string' ? token : digestOf(held ?? null).slice(0, 24);
};

/**
 * When the current lock value was taken. A lock written by an earlier version may have no time; its
 * age then counts from the first time anyone saw it here.
 */
async function takenAt(kv: Kv, key: string, held: unknown, owner: LockOwner): Promise<number> {
  const at = Date.parse(String((held as Partial<LockRecord> | null)?.at));
  if (Number.isFinite(at)) return at;
  // No store expiry here: a re-seen marker would restart the clock and the old lock would never clear.
  const seenKey = `${key}:seen:${identity(held)}`;
  await kv.setIfAbsent(seenKey, { at: owner.now() });
  const seen = Date.parse(String((await kv.get<{ at?: string }>(seenKey))?.at));
  return Number.isFinite(seen) ? seen : Date.parse(owner.now());
}

/**
 * Take `key`, or take over a lock older than `lifetimeMs`. `mayTakeOver` can veto a takeover (for
 * example, when the work the stale holder was doing has since been committed). Returns null if held.
 */
export async function acquireLock(kv: Kv, key: string, owner: LockOwner, opts: { lifetimeMs?: number; mayTakeOver?: () => Promise<boolean> } = {}): Promise<HeldLock | null> {
  const record: LockRecord = { by: owner.accountId ?? 'unknown', at: owner.now(), token: newToken(owner), ...(owner.correlationId ? { correlationId: owner.correlationId } : {}) };
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await kv.setIfAbsent(key, record, ttl)) return { key, token: record.token, tookOver: false };
    const held = await kv.get<unknown>(key);
    if (held === undefined) continue; // released between the two calls
    const age = Date.parse(owner.now()) - await takenAt(kv, key, held, owner);
    if (!(age > (opts.lifetimeMs ?? LOCK_LIFETIME_MS))) return null;
    if (opts.mayTakeOver && !(await opts.mayTakeOver())) return null;
    // Exactly one contender claims the takeover of this particular stale lock. The claim is itself a
    // leased lock, so a claimant killed between claiming and replacing cannot block it for good.
    const lifetimeMs = opts.lifetimeMs ?? LOCK_LIFETIME_MS;
    if (!(await acquireLock(kv, `${key}:takeover:${identity(held)}`, owner, { lifetimeMs }))) return null;
    if (identity(await kv.get<unknown>(key)) !== identity(held)) return null;
    await kv.set(key, record, ttl);
    return { key, token: record.token, tookOver: true };
  }
  return null;
}

/** True while `lock` is still the value at its key (it was not taken over). */
export async function stillHeld(kv: Kv, lock: HeldLock): Promise<boolean> {
  return (await kv.get<Partial<LockRecord>>(lock.key))?.token === lock.token;
}

/** Release only a lock this caller still holds; never delete a lock someone else took over. */
export async function releaseLock(kv: Kv, lock: HeldLock): Promise<void> {
  if (await stillHeld(kv, lock)) await kv.delete(lock.key);
}
