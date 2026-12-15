import type { Mapping, Placement } from './model.ts';
import { type Span, intersect, length } from './interval.ts';
import { add, ceil, div, floor, mul, rat, sub, type Rational } from './rational.ts';

/**
 * Map a half-open span of child frames to the half-open span of parent output frames
 * whose sampled child frame falls inside it. Returns null for no overlap.
 * For 'unknown' mappings returns the whole placement when the child range may overlap.
 */
export function mapChildSpanToParent(p: Placement, child: Span): Span | null {
  const len = length(p.parentSpan);
  const local = mapToLocal(p.mapping, child, len);
  if (!local) return null;
  const clipped = intersect(local, { start: 0, end: len });
  if (!clipped) return null;
  return { start: p.parentSpan.start + clipped.start, end: p.parentSpan.start + clipped.end };
}

function mapToLocal(m: Mapping, child: Span, len: number): Span | null {
  if (child.end <= child.start || len <= 0) return null;
  switch (m.kind) {
    case 'linear': {
      // floor(s0 + i r) in [a, b)  <=>  a <= s0 + i r < b  <=>  ceil((a - s0)/r) <= i < ceil((b - s0)/r)
      const lo = ceil(div(sub(rat(child.start), m.s0), m.r));
      const hi = ceil(div(sub(rat(child.end), m.s0), m.r));
      return lo < hi ? { start: lo, end: hi } : null;
    }
    case 'reverse': {
      // end - 1 - i in [a, b)  <=>  end - b <= i < end - a
      const lo = m.end - child.end;
      const hi = m.end - child.start;
      return lo < hi ? { start: lo, end: hi } : null;
    }
    case 'freeze':
      return m.frame >= child.start && m.frame < child.end ? { start: 0, end: len } : null;
    case 'unknown':
      if (m.childRange && !intersect(m.childRange, child)) return null;
      return { start: 0, end: len };
  }
}

/** Child frame sampled at local index i, or null when the mapping is unknown. */
export function childFrameAt(m: Mapping, i: number): number | null {
  switch (m.kind) {
    case 'linear':
      return floor(add(m.s0, mul(rat(i), m.r)));
    case 'reverse':
      return m.end - 1 - i;
    case 'freeze':
      return m.frame;
    case 'unknown':
      return null;
  }
}

/** The half-open child frame range a placement can read, or null if unknown and unbounded. */
export function childRangeOf(p: Placement): Span | null {
  const len = length(p.parentSpan);
  const m = p.mapping;
  if (len <= 0) return { start: 0, end: 0 };
  switch (m.kind) {
    case 'linear': {
      const first = floor(m.s0);
      const last = floor(add(m.s0, mul(rat(len - 1), m.r)));
      return { start: first, end: last + 1 };
    }
    case 'reverse':
      return { start: m.end - len, end: m.end };
    case 'freeze':
      return { start: m.frame, end: m.frame + 1 };
    case 'unknown':
      return m.childRange ?? null;
  }
}

export const forward = (sourceStart: number): Mapping => ({ kind: 'linear', s0: rat(sourceStart), r: rat(1) });
export const linear = (s0: Rational, r: Rational): Mapping => ({ kind: 'linear', s0, r });

export function describeMapping(m: Mapping): string {
  switch (m.kind) {
    case 'linear':
      return m.r.num === m.r.den ? 'forward 1×' : `retime ×${m.r.den === 1 ? m.r.num : `${m.r.num}/${m.r.den}`}`;
    case 'reverse':
      return 'reverse 1×';
    case 'freeze':
      return `freeze on ${m.frame}`;
    case 'unknown':
      return `unsupported: ${m.reason}`;
  }
}
