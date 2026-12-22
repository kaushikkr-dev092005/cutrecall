/**
 * Safety margin: how far a clear delivery is from becoming a hold.
 * Frame margin is the number of source frames the restriction could grow by (at either end)
 * before this delivery would show a restricted frame. Time margin is how far the publish time
 * sits outside the restriction's time window. Both are computed with the real exposure trace.
 */
import { CampaignIndex } from './graph.ts';
import { traceEdit } from './exposure.ts';
import { asOfOf, isPublished, type AnalyzeOptions } from './analysis.ts';
import { assetKey, editKey, type Delivery, type Restriction } from './model.ts';
import { policyApplies } from './policy.ts';
import { parseInstant } from './time.ts';

export interface DeliveryMargin {
  readonly restrictionId: string;
  readonly restrictionLabel: string;
  /** Restricted frames already reach this delivery's output (inside or outside the policy window). */
  readonly overlapping: boolean;
  /** Frames the restriction can grow before the first frame of this delivery is affected. Null when no growth within the source reaches it. */
  readonly frames: { readonly value: number; readonly side: 'end' | 'start'; readonly nextFrame: number } | null;
  /** Minutes between the evaluation instant and the edge of the restriction's time window, when the window excludes this delivery. */
  readonly minutes: { readonly value: number; readonly relation: 'after-lift' | 'before-start' } | null;
  /** Whether the restriction applies to this delivery's region, outlet and time. */
  readonly applies: boolean;
  readonly summary: string;
}

const hits = (ix: CampaignIndex, r: Restriction, k: string): boolean => traceEdit(ix, r, k).length > 0;

/** Smallest growth e in [1, max] such that the grown restriction reaches the delivery; null if none. Growth is monotonic. */
function minimalGrowth(ix: CampaignIndex, r: Restriction, k: string, side: 'end' | 'start', max: number): number | null {
  if (max <= 0) return null;
  const grown = (e: number): Restriction => ({ ...r, span: side === 'end' ? { start: r.span.start, end: r.span.end + e } : { start: r.span.start - e, end: r.span.end } });
  if (!hits(ix, grown(max), k)) return null;
  let lo = 1, hi = max;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (hits(ix, grown(mid), k)) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

function usesAsset(ix: CampaignIndex, k: string, target: string, seen = new Set<string>()): boolean {
  if (seen.has(k)) return false;
  seen.add(k);
  const e = ix.edit(k);
  if (!e) return false;
  return e.placements.some((p) => {
    const r = ix.resolve(p.child);
    return r.kind === 'asset' ? assetKey(r.asset) === target : r.kind === 'edit' ? usesAsset(ix, editKey(r.edit), target, seen) : false;
  });
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Margins for one delivery against every restriction on a source it uses. */
export function deliveryMargins(ix: CampaignIndex, d: Delivery, opts: AnalyzeOptions = {}): DeliveryMargin[] {
  const k = editKey(d.edit);
  if (!ix.edit(k)) return [];
  const asOf = asOfOf(ix.campaign, opts);
  const at = isPublished(d, asOf) ? asOf! : d.publishAt;
  const out: DeliveryMargin[] = [];
  for (const r of ix.campaign.restrictions) {
    const target = assetKey(r.asset);
    if (!usesAsset(ix, k, target)) continue;
    const asset = ix.assets.get(target);
    const policy = policyApplies(r, d, at);
    const overlapping = hits(ix, r, k);
    let frames: DeliveryMargin['frames'] = null;
    if (!overlapping && asset) {
      const after = minimalGrowth(ix, r, k, 'end', asset.available.end - r.span.end);
      const before = minimalGrowth(ix, r, k, 'start', r.span.start - asset.available.start);
      if (after !== null && (before === null || after <= before)) frames = { value: after - 1, side: 'end', nextFrame: r.span.end + after - 1 };
      else if (before !== null) frames = { value: before - 1, side: 'start', nextFrame: r.span.start - before };
    }
    let minutes: DeliveryMargin['minutes'] = null;
    const t = parseInstant(at);
    if (r.before !== undefined && t >= parseInstant(r.before)) minutes = { value: Math.floor((t - parseInstant(r.before)) / 60_000), relation: 'after-lift' };
    else if (r.notBefore !== undefined && t < parseInstant(r.notBefore)) minutes = { value: Math.floor((parseInstant(r.notBefore) - t) / 60_000), relation: 'before-start' };
    const parts: string[] = [];
    if (overlapping) parts.push(policy.applies ? 'restricted frames already reach the output' : 'uses restricted frames, outside the restriction window');
    else if (frames) parts.push(`${plural(frames.value, 'frame')} of margin: source frame ${frames.nextFrame} is the next one this cut shows`);
    else parts.push('no growth of the restriction within the source reaches this cut');
    if (minutes) parts.push(minutes.relation === 'after-lift' ? `publishes ${plural(minutes.value, 'minute')} after the lift` : `publishes ${plural(minutes.value, 'minute')} before the restriction starts`);
    out.push({ restrictionId: r.id, restrictionLabel: r.label, overlapping, frames, minutes, applies: policy.applies, summary: parts.join('; ') });
  }
  return out;
}
