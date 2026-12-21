import { describe, expect, it } from 'vitest';
import { chainEvent, verifyChain, type AuditEvent } from '../src/index.ts';
import { canonicalJson, sha256Text } from '../src/index.ts';

const build = (n: number): AuditEvent[] => {
  const out: AuditEvent[] = [];
  for (let i = 0; i < n; i++)
    out.push(chainEvent(out[i - 1], { at: `2026-12-18T09:${String(i % 60).padStart(2, '0')}:00Z`, actor: 'a', action: 'x', subject: `s${i}`, priorDigest: `p${i}`, newDigest: `n${i}`, correlationId: `c${i}` }));
  return out;
};
/** Re-seal an event after editing its body, so only the link (not the hash) is wrong. */
const reseal = (e: Omit<AuditEvent, 'hash'>): AuditEvent => ({ ...e, hash: sha256Text(canonicalJson(e)) });

describe('verifyChain', () => {
  it('verifies a chain from genesis and an empty chain', () => {
    expect(verifyChain(build(5))).toEqual({ ok: true });
    expect(verifyChain([])).toEqual({ ok: true });
  });

  it('verifies a window that starts after sequence 1', () => {
    const all = build(450);
    const window = all.slice(-200);
    expect(window[0]!.seq).toBe(251);
    expect(verifyChain(window)).toEqual({ ok: true });
    expect(verifyChain(all.slice(1, 3))).toEqual({ ok: true });
  });

  it('still catches a tampered body inside a window', () => {
    const w = build(30).slice(10);
    w[5] = { ...w[5]!, actor: 'mallory' };
    expect(verifyChain(w)).toEqual({ ok: false, brokenAt: w[5]!.seq });
  });

  it('still catches a broken link and a dropped event inside a window', () => {
    const w = build(30).slice(10);
    expect(verifyChain([...w.slice(0, 4), ...w.slice(5)])).toEqual({ ok: false, brokenAt: w[5]!.seq });
    const relinked = reseal({ ...(({ hash: _h, ...b }) => b)(w[3]!), prev: 'f'.repeat(64) });
    expect(verifyChain([...w.slice(0, 3), relinked, ...w.slice(4)])).toEqual({ ok: false, brokenAt: w[3]!.seq });
  });

  it('catches a tampered first event of a window by its own hash', () => {
    const w = build(30).slice(10);
    w[0] = { ...w[0]!, subject: 'other' };
    expect(verifyChain(w)).toEqual({ ok: false, brokenAt: w[0]!.seq });
  });

  it('rejects a window whose first event claims seq 1 with a non-zero prev', () => {
    const first = build(2)[0]!;
    const { hash: _h, ...body } = first;
    const forged = reseal({ ...body, prev: 'a'.repeat(64) });
    expect(forged.seq).toBe(1);
    expect(verifyChain([forged])).toEqual({ ok: false, brokenAt: 1 });
  });

  it('rejects a non-integer or non-positive first sequence', () => {
    const e = build(1)[0]!;
    const { hash: _h, ...body } = e;
    for (const seq of [0, -3, 1.5]) expect(verifyChain([reseal({ ...body, seq })]).ok).toBe(false);
  });

  it('rejects a skipped sequence number even when the hashes link', () => {
    const all = build(4);
    const { hash: _h, ...body } = all[3]!;
    const jumped = reseal({ ...body, seq: 9 });
    expect(verifyChain([...all.slice(0, 3), jumped])).toEqual({ ok: false, brokenAt: 9 });
  });
});
