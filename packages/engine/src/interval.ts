/** Zero-based, half-open integer frame interval [start, end). */
export interface Span {
  readonly start: number;
  readonly end: number;
}

export function span(start: number, end: number): Span {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) throw new RangeError(`Non-integer span [${start},${end})`);
  if (end < start) throw new RangeError(`Inverted span [${start},${end})`);
  return { start, end };
}

export const length = (s: Span): number => s.end - s.start;
export const isEmpty = (s: Span): boolean => s.end <= s.start;

export function intersect(a: Span, b: Span): Span | null {
  const lo = Math.max(a.start, b.start);
  const hi = Math.min(a.end, b.end);
  return lo < hi ? { start: lo, end: hi } : null;
}

export const contains = (s: Span, frame: number): boolean => frame >= s.start && frame < s.end;
export const shift = (s: Span, by: number): Span => ({ start: s.start + by, end: s.end + by });

/** Sort and merge overlapping or touching spans. */
export function union(spans: readonly Span[]): Span[] {
  const sorted = spans.filter((s) => s.end > s.start).slice().sort((a, b) => a.start - b.start || a.end - b.end);
  const out: Span[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.start <= last.end) out[out.length - 1] = { start: last.start, end: Math.max(last.end, s.end) };
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}

export const totalLength = (spans: readonly Span[]): number => union(spans).reduce((n, s) => n + length(s), 0);

export function subtract(a: Span, b: Span): Span[] {
  const i = intersect(a, b);
  if (!i) return [a];
  const out: Span[] = [];
  if (a.start < i.start) out.push({ start: a.start, end: i.start });
  if (i.end < a.end) out.push({ start: i.end, end: a.end });
  return out;
}

/** Human-facing inclusive label, e.g. [240,252) -> "240–251". */
export function inclusiveLabel(s: Span): string {
  if (isEmpty(s)) return 'none';
  return s.end - s.start === 1 ? `${s.start}` : `${s.start}–${s.end - 1}`;
}

export const spanKey = (s: Span): string => `[${s.start},${s.end})`;
