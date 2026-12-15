/**
 * Exact rational arithmetic for frame rates and retimes.
 * Values are kept as reduced integer fractions with a positive denominator.
 * All inputs must be safe integers; operations throw rather than lose precision.
 */
export interface Rational {
  readonly num: number;
  readonly den: number;
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

function safe(n: number, what: string): number {
  if (!Number.isSafeInteger(n)) throw new RangeError(`Rational overflow in ${what}: ${n}`);
  return n;
}

export function rat(num: number, den = 1): Rational {
  if (den === 0) throw new RangeError('Rational denominator is zero');
  safe(num, 'numerator');
  safe(den, 'denominator');
  const g = gcd(num, den);
  const sign = den < 0 ? -1 : 1;
  return { num: (sign * num) / g, den: (sign * den) / g };
}

export const ONE = rat(1);
export const ZERO = rat(0);

export const add = (a: Rational, b: Rational): Rational =>
  rat(safe(a.num * b.den + b.num * a.den, 'add'), safe(a.den * b.den, 'add'));
export const sub = (a: Rational, b: Rational): Rational =>
  rat(safe(a.num * b.den - b.num * a.den, 'sub'), safe(a.den * b.den, 'sub'));
export const mul = (a: Rational, b: Rational): Rational =>
  rat(safe(a.num * b.num, 'mul'), safe(a.den * b.den, 'mul'));
export const div = (a: Rational, b: Rational): Rational => {
  if (b.num === 0) throw new RangeError('Division by zero');
  return rat(safe(a.num * b.den, 'div'), safe(a.den * b.num, 'div'));
};
export const cmp = (a: Rational, b: Rational): number => a.num * b.den - b.num * a.den;
export const eq = (a: Rational, b: Rational): boolean => a.num === b.num && a.den === b.den;
export const isInteger = (a: Rational): boolean => a.den === 1;

/** floor and ceil of a rational, exact (corrects float division error in either direction). */
export function floor(a: Rational): number {
  let q = Math.floor(a.num / a.den);
  while (q * a.den > a.num) q--;
  while ((q + 1) * a.den <= a.num) q++;
  return q;
}
export const ceil = (a: Rational): number => -floor(rat(-a.num, a.den));

export const toNumber = (a: Rational): number => a.num / a.den;
export const toString = (a: Rational): string => (a.den === 1 ? `${a.num}` : `${a.num}/${a.den}`);

const NTSC: ReadonlyArray<[number, Rational]> = [
  [23.976, rat(24000, 1001)],
  [29.97, rat(30000, 1001)],
  [47.952, rat(48000, 1001)],
  [59.94, rat(60000, 1001)],
  [119.88, rat(120000, 1001)],
];

/**
 * Convert a declared floating-point rate (as written by OTIO) to an exact rational.
 * Integer rates stay integers. NTSC rates must be within 1e-3 of the nominal value.
 * Any other non-integer rate is rejected rather than silently rounded.
 */
export function rateFromNumber(rate: number): Rational {
  if (!Number.isFinite(rate) || rate <= 0 || rate > 1000) throw new RangeError(`Invalid frame rate ${rate}`);
  const r = Math.round(rate);
  if (Math.abs(rate - r) < 1e-9) return rat(r);
  for (const [nominal, exact] of NTSC) {
    if (Math.abs(rate - toNumber(exact)) < 1e-6 || Math.abs(rate - nominal) < 1e-9) return exact;
  }
  // Exact decimal rates such as 12.5 are representable without loss.
  for (const den of [2, 4, 5, 8, 10, 100, 1000]) {
    const n = rate * den;
    if (Math.abs(n - Math.round(n)) < 1e-9) return rat(Math.round(n), den);
  }
  throw new RangeError(`Frame rate ${rate} is not a supported exact rate`);
}

/** Convert a time value expressed at `fromRate` frames into frames at `toRate`. Returns an exact rational. */
export function convertFrames(value: Rational, fromRate: Rational, toRate: Rational): Rational {
  return mul(value, div(toRate, fromRate));
}

/** Parse an OTIO-style float frame value into an exact rational frame count (multiples of 1/1000). */
export function framesFromNumber(value: number): Rational {
  if (!Number.isFinite(value)) throw new RangeError(`Invalid time value ${value}`);
  const r = Math.round(value);
  if (Math.abs(value - r) < 1e-6) return rat(r);
  return rat(Math.round(value * 1000), 1000);
}
