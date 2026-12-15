/**
 * Independent reference oracle. Deliberately naive: walks every output frame and every layer,
 * computes sampled child frames with its own formulas and recurses. Shares only data types with
 * the engine, never its mapping or interval code. Test-only; not part of any app bundle.
 */
import type { Campaign, Placement, Restriction } from '../../packages/engine/src/model.ts';

function childFrame(p: Placement, i: number): number | 'any' {
  const m = p.mapping;
  if (m.kind === 'linear') {
    // floor((s0.num * r.den + i * r.num * s0.den) / (s0.den * r.den)) using BigInt
    const num = BigInt(m.s0.num) * BigInt(m.r.den) + BigInt(i) * BigInt(m.r.num) * BigInt(m.s0.den);
    const den = BigInt(m.s0.den) * BigInt(m.r.den);
    let q = num / den;
    if (num % den !== 0n && num < 0n) q -= 1n;
    return Number(q);
  }
  if (m.kind === 'reverse') return m.end - 1 - i;
  if (m.kind === 'freeze') return m.frame;
  return 'any';
}

/** For edit k, the set of output frames where restricted source frames may appear on any enabled video layer. */
export function exposedFrames(c: Campaign, r: Restriction, k: string, depth = 0): Set<number> {
  const out = new Set<number>();
  if (depth > 40) return out;
  const e = c.edits.find((x) => `${x.id}@${x.revision}` === k);
  if (!e) return out;
  for (const p of e.placements) {
    if (!p.enabled || p.track.kind !== 'video') continue;
    let inner: Set<number> | null = null;
    if (p.child.kind === 'edit') inner = exposedFrames(c, r, `${p.child.id}@${p.child.revision}`, depth + 1);
    for (let f = p.parentSpan.start; f < p.parentSpan.end; f++) {
      const cf = childFrame(p, f - p.parentSpan.start);
      if (p.child.kind === 'asset') {
        if (p.child.id !== r.asset.id || p.child.revision !== r.asset.revision) continue;
        if (cf === 'any' || (cf >= r.span.start && cf < r.span.end)) out.add(f);
      } else if (inner) {
        if (cf === 'any' ? inner.size > 0 : inner.has(cf)) out.add(f);
      }
    }
  }
  return out;
}
