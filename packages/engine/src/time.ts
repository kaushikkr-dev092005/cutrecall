/** Absolute instants as epoch milliseconds, with IANA-zone display and DST-safe local entry. */

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})$/;

/** Parse an ISO 8601 instant. An explicit offset or Z is mandatory, so no instant depends on the host zone. */
export function parseInstant(iso: string): number {
  const m = ISO.exec(iso);
  if (!m) throw new RangeError(`Not an absolute ISO instant with offset: ${iso}`);
  const [, y, mo, d, h, mi, s = '0', ms = '0', off] = m;
  const Y = +y!, M = +mo!, D = +d!, H = +h!, MI = +mi!, S = +s;
  const daysIn = new Date(Date.UTC(Y, M, 0)).getUTCDate();
  if (M < 1 || M > 12 || D < 1 || D > daysIn || H > 23 || MI > 59 || S > 59) throw new RangeError(`Invalid calendar time: ${iso}`);
  const base = Date.UTC(Y, M - 1, D, H, MI, S, +ms.padEnd(3, '0'));
  if (off === 'Z') return base;
  const sign = off![0] === '-' ? -1 : 1;
  const oh = +off!.slice(1, 3), om = +off!.slice(4, 6);
  if (oh > 14 || om > 59) throw new RangeError(`Invalid UTC offset: ${iso}`);
  return base - sign * (oh * 60 + om) * 60_000;
}

export const toIsoUtc = (ms: number): string => new Date(ms).toISOString().replace('.000Z', 'Z');

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(zone: string): Intl.DateTimeFormat {
  let f = fmtCache.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    fmtCache.set(zone, f);
  }
  return f;
}

export function isValidZone(zone: string): boolean {
  try {
    fmt(zone);
    return true;
  } catch {
    return false;
  }
}

export interface WallTime {
  readonly date: string; // YYYY-MM-DD
  readonly time: string; // HH:MM:SS
}

export function wallTime(ms: number, zone: string): WallTime {
  const parts = Object.fromEntries(fmt(zone).formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

/** Offset of `zone` from UTC at instant `ms`, in minutes. */
export function offsetMinutes(ms: number, zone: string): number {
  const w = wallTime(ms, zone);
  const asUtc = Date.UTC(+w.date.slice(0, 4), +w.date.slice(5, 7) - 1, +w.date.slice(8, 10), +w.time.slice(0, 2), +w.time.slice(3, 5), +w.time.slice(6, 8));
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

export function formatOffset(min: number): string {
  const s = min < 0 ? '-' : '+';
  const a = Math.abs(min);
  return `${s}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** ISO instant with the zone's offset at that instant, e.g. 2026-12-20T17:30:00+05:30. */
export function toIsoInZone(ms: number, zone: string): string {
  const w = wallTime(ms, zone);
  return `${w.date}T${w.time}${formatOffset(offsetMinutes(ms, zone))}`;
}

export type LocalResolution =
  | { readonly kind: 'ok'; readonly instant: number }
  | { readonly kind: 'ambiguous'; readonly options: readonly { readonly instant: number; readonly offset: string }[] }
  | { readonly kind: 'nonexistent'; readonly message: string };

/**
 * Convert a wall-clock time in an IANA zone to an instant. Ambiguous (fall-back) and
 * nonexistent (spring-forward) times are reported instead of guessed.
 */
export function localToInstant(date: string, time: string, zone: string): LocalResolution {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}(:\d{2})?$/.test(time)) throw new RangeError('Use YYYY-MM-DD and HH:MM[:SS]');
  const t = time.length === 5 ? `${time}:00` : time;
  const naive = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10), +t.slice(0, 2), +t.slice(3, 5), +t.slice(6, 8));
  const candidates = new Set<number>();
  for (const probe of [naive - 36 * 3600_000, naive - 12 * 3600_000, naive, naive + 12 * 3600_000, naive + 36 * 3600_000]) {
    candidates.add(offsetMinutes(probe, zone));
  }
  const hits: { instant: number; offset: string }[] = [];
  for (const off of [...candidates].sort((a, b) => a - b)) {
    const instant = naive - off * 60_000;
    const w = wallTime(instant, zone);
    if (w.date === date && w.time === t) hits.push({ instant, offset: formatOffset(off) });
  }
  const unique = [...new Map(hits.map((h) => [h.instant, h])).values()].sort((a, b) => a.instant - b.instant);
  if (unique.length === 1) return { kind: 'ok', instant: unique[0]!.instant };
  if (unique.length > 1) return { kind: 'ambiguous', options: unique };
  return { kind: 'nonexistent', message: `${date} ${t} does not exist in ${zone} (clocks skip this time)` };
}

export function describeInstant(ms: number, zone: string): { local: string; utc: string; zone: string } {
  const w = wallTime(ms, zone);
  const u = wallTime(ms, 'UTC');
  return { local: `${w.date} ${w.time.slice(0, 5)}${w.time.endsWith(':00') ? '' : w.time.slice(5)} ${formatOffset(offsetMinutes(ms, zone))}`, utc: `${u.date} ${u.time} UTC`, zone };
}
