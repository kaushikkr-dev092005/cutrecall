import type { Delivery, Restriction } from './model.ts';
import { parseInstant } from './time.ts';

export interface PolicyCheck {
  readonly applies: boolean;
  /** Human-readable reasons, always including what was checked. */
  readonly reasons: readonly string[];
}

/**
 * Does restriction r apply to delivery d at its planned publication?
 * Time windows are half-open: a publication exactly at `before` is outside the embargo.
 */
export function policyApplies(r: Restriction, d: Delivery, publishAtOverride?: string): PolicyCheck {
  const at = parseInstant(publishAtOverride ?? d.publishAt);
  const reasons: string[] = [];
  let applies = true;
  if (r.before !== undefined) {
    const lift = parseInstant(r.before);
    if (at < lift) reasons.push(`publishes ${fmtDelta(lift - at)} before the restriction lifts`);
    else {
      applies = false;
      reasons.push(at === lift ? 'publishes exactly at the lift time, which is outside the restriction' : `publishes ${fmtDelta(at - lift)} after the restriction lifts`);
    }
  }
  if (r.notBefore !== undefined) {
    const start = parseInstant(r.notBefore);
    if (at < start) {
      applies = false;
      reasons.push('publishes before the restriction starts');
    }
  }
  if (r.territories?.length) {
    if (r.territories.includes(d.region) || r.territories.includes('*')) reasons.push(`region ${d.region} is restricted`);
    else {
      applies = false;
      reasons.push(`region ${d.region} is not in ${r.territories.join(', ')}`);
    }
  }
  if (r.outlets?.length) {
    if (r.outlets.includes(d.outlet)) reasons.push(`outlet ${d.outlet} is restricted`);
    else {
      applies = false;
      reasons.push(`outlet ${d.outlet} is not in ${r.outlets.join(', ')}`);
    }
  }
  if (!reasons.length) reasons.push('restriction has no time, region or outlet limits');
  return { applies, reasons };
}

function fmtDelta(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  if (m < 60) return rest ? `${m} min ${rest} s` : `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}
