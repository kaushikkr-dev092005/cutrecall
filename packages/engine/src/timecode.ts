import type { Rational } from './rational.ts';

/**
 * SMPTE-style display only. Physical frame counts never change; drop-frame skips frame *labels*
 * 00 and 01 (or 00-03 at 59.94) at the start of each minute except every tenth minute.
 */
export function timecode(frame: number, rate: Rational, opts: { dropFrame?: boolean; offsetFrames?: number } = {}): string {
  const nominal = Math.round(rate.num / rate.den);
  let f = frame + (opts.offsetFrames ?? 0);
  const neg = f < 0;
  f = Math.abs(f);
  const df = !!opts.dropFrame && rate.den === 1001 && (nominal === 30 || nominal === 60);
  if (df) {
    const drop = nominal === 30 ? 2 : 4;
    const perMin = nominal * 60 - drop;
    const per10 = perMin * 10 + drop;
    const d = Math.floor(f / per10);
    const m = f % per10;
    f += drop * 9 * d + (m > drop ? drop * Math.floor((m - drop) / perMin) : 0);
  }
  const ff = f % nominal;
  const s = Math.floor(f / nominal);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${neg ? '-' : ''}${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}${df ? ';' : ':'}${pad(ff)}`;
}
