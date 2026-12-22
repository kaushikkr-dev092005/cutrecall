/**
 * OpenTimelineIO export of an edit revision, so an editor can open a repaired cut directly.
 * Written to round-trip through importOtio: the same sampling contract, identities in
 * metadata.cutrecall, nested edits as nested Stacks, and transitions rebuilt from their handles.
 * Anything that cannot be expressed exactly is listed in `warnings` and kept flagged in the file.
 */
import { CampaignIndex } from './graph.ts';
import { editKey, type Campaign, type EditRevision, type Placement } from './model.ts';
import { childRangeOf } from './mapping.ts';
import { div, eq, rat, toNumber, type Rational } from './rational.ts';

type Obj = Record<string, unknown>;

const RT = (value: number, rate: Rational): Obj => ({ OTIO_SCHEMA: 'RationalTime.1', value, rate: toNumber(rate) });
const TR = (start: number, startRate: Rational, duration: number, durationRate: Rational = startRate): Obj => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: RT(start, startRate), duration: RT(duration, durationRate) });

/** A rational frame value as an OTIO float. Exact when the denominator divides 1000 (the importer's precision). */
function value(r: Rational, what: string, warnings: string[]): number {
  if (1000 % r.den !== 0) warnings.push(`${what}: ${r.num}/${r.den} is not a multiple of 1/1000 of a frame; written as ${toNumber(r).toFixed(3)}`);
  return Math.round(toNumber(r) * 1000) / 1000;
}

const isHandle = (p: Placement) => /\+(head|tail)$/.test(p.occurrenceId);

export interface OtioExport {
  readonly text: string;
  readonly warnings: readonly string[];
  readonly fileName: string;
}

/** Export edit `k` (and every edit it nests) as an OTIO Timeline.1 document. */
export function exportOtio(c: Campaign, k: string): OtioExport {
  const ix = new CampaignIndex(c);
  const root = ix.edit(k);
  if (!root) throw new Error(`Edit ${k} is not loaded`);
  const warnings: string[] = [];
  const stack = stackOf(ix, root, warnings, new Set([k]));
  const doc = {
    OTIO_SCHEMA: 'Timeline.1',
    name: root.label,
    global_start_time: RT(0, root.rate),
    metadata: { cutrecall: { editId: root.id, version: root.revision, exportedFrom: k, ...(root.derivedFrom ? { derivedFrom: root.derivedFrom } : {}) } },
    tracks: stack,
  };
  return { text: JSON.stringify(doc, null, 2), warnings, fileName: `${root.id}-r${root.revision}.otio` };
}

function stackOf(ix: CampaignIndex, e: EditRevision, warnings: string[], path: Set<string>): Obj {
  const byTrack = new Map<number, Placement[]>();
  for (const p of e.placements) byTrack.set(p.track.index, [...(byTrack.get(p.track.index) ?? []), p]);
  const tracks: Obj[] = [];
  const indexes = [...byTrack.keys()].sort((a, b) => a - b);
  // The importer numbers tracks by position, so empty track indexes become empty tracks.
  for (let ti = 0; ti <= (indexes.at(-1) ?? -1); ti++) {
    const ps = byTrack.get(ti) ?? [];
    const t = ps[0]?.track ?? { index: ti, name: `V${ti + 1}`, kind: 'video' as const };
    const { children, end } = trackChildren(ix, e, ps, warnings, path);
    if (ti === 0 && end < e.duration) children.push({ OTIO_SCHEMA: 'Gap.1', metadata: {}, source_range: TR(0, e.rate, e.duration - end) });
    tracks.push({ OTIO_SCHEMA: 'Track.1', name: t.name, kind: t.kind === 'audio' ? 'Audio' : 'Video', metadata: {}, children });
  }
  if (!tracks.length) tracks.push({ OTIO_SCHEMA: 'Track.1', name: 'V1', kind: 'Video', children: [{ OTIO_SCHEMA: 'Gap.1', metadata: {}, source_range: TR(0, e.rate, e.duration) }] });
  return { OTIO_SCHEMA: 'Stack.1', name: e.label, metadata: {}, children: tracks };
}

function trackChildren(ix: CampaignIndex, e: EditRevision, ps: readonly Placement[], warnings: string[], path: Set<string>): { children: Obj[]; end: number } {
  const main = ps.filter((p) => !isHandle(p)).sort((a, b) => a.parentSpan.start - b.parentSpan.start);
  const handle = (occ: string, side: 'head' | 'tail') => ps.find((p) => p.occurrenceId === `${occ}+${side}`);
  const frames = (p: Placement | undefined) => (p ? p.parentSpan.end - p.parentSpan.start : 0);
  const dissolve = (inFrames: number, outFrames: number): Obj => ({ OTIO_SCHEMA: 'Transition.1', name: 'Dissolve', transition_type: 'SMPTE_Dissolve', metadata: {}, in_offset: RT(inFrames, e.rate), out_offset: RT(outFrames, e.rate) });
  const gap = (length: number): Obj => ({ OTIO_SCHEMA: 'Gap.1', metadata: {}, source_range: TR(0, e.rate, length) });
  const children: Obj[] = [];
  let pos = 0;
  main.forEach((p, i) => {
    const prev = main[i - 1];
    // Handle frames are blended and force review. Each one is written as a transition so the importer rebuilds it.
    const tail = prev ? handle(prev.occurrenceId, 'tail') : undefined;
    const head = handle(p.occurrenceId, 'head');
    if (p.parentSpan.start < pos) {
      warnings.push(`${p.label} (${p.occurrenceId}) overlaps the previous item on ${p.track.name}; it was moved after it, so check its position`);
      if (tail || head) warnings.push(`Transition into ${p.label} (${p.occurrenceId}) sits on an overlap; its handle frames were not exported, so review that cut`);
    } else if (p.parentSpan.start > pos) {
      // A gap: the previous item fades out before it, this item fades in after it.
      if (tail) children.push(dissolve(0, frames(tail)));
      children.push(gap(p.parentSpan.start - pos));
      if (head) children.push(dissolve(frames(head), 0));
    } else if (tail || head) children.push(dissolve(frames(head), frames(tail)));
    children.push(itemOf(ix, e, p, warnings, path));
    pos = Math.max(pos, p.parentSpan.start) + (p.parentSpan.end - p.parentSpan.start);
  });
  // A fade out after the last item. The importer clips handles to the track, so the track must extend over it.
  const last = main.at(-1);
  const tail = last ? handle(last.occurrenceId, 'tail') : undefined;
  if (tail) {
    children.push(dissolve(0, frames(tail)), gap(frames(tail)));
    pos += frames(tail);
  }
  const orphan = ps.filter((p) => isHandle(p) && !main.some((m) => p.occurrenceId.startsWith(`${m.occurrenceId}+`)));
  for (const p of orphan) warnings.push(`Transition handle ${p.occurrenceId} has no clip; not exported`);
  return { children, end: pos };
}

function itemOf(ix: CampaignIndex, e: EditRevision, p: Placement, warnings: string[], path: Set<string>): Obj {
  const len = p.parentSpan.end - p.parentSpan.start;
  const res = ix.resolve(p.child);
  const meta = { cutrecall: { occurrenceId: p.occurrenceId, ...(p.sharedEditId ? { sharedEditId: p.sharedEditId } : {}) } };
  const common = { name: p.label, enabled: p.enabled, metadata: meta };
  if (res.kind === 'edit' && !res.viaArtifact) {
    const k = editKey(res.edit);
    if (path.has(k)) throw new Error(`Composition cycle through ${k}; cannot export`);
    if (!eq(res.edit.rate, e.rate)) warnings.push(`${p.label}: nested ${k} runs at a different rate from ${editKey(e)}; the importer reads nested items at the timeline rate`);
    const { start, effects } = timing(p, rat(1), `${p.label} (${p.occurrenceId})`, warnings);
    const nested = stackOf(ix, res.edit, warnings, new Set([...path, k]));
    return { ...nested, ...common, source_range: TR(value(start, `${p.label} start`, warnings), e.rate, len), effects };
  }
  // Media: a source asset, a re-imported render, or an unresolved reference.
  let mediaRate = e.rate;
  let ref: Obj;
  if (res.kind === 'asset') {
    mediaRate = res.asset.rate;
    ref = {
      OTIO_SCHEMA: 'ExternalReference.1',
      name: res.asset.label,
      target_url: `cutrecall://asset/${res.asset.id}@${res.asset.revision}`,
      // Engine frame numbers count from the file's first frame, which is what the importer reads from available_range.
      available_range: TR(0, mediaRate, res.asset.available.end),
      metadata: { cutrecall: { assetId: res.asset.id, revision: res.asset.revision }, ...(res.asset.sha256 ? { sha256: res.asset.sha256 } : {}) },
    };
  } else if (p.child.kind === 'artifact') {
    const m = ix.manifestsBySha.get(p.child.sha256);
    if (m) mediaRate = m.rate;
    ref = {
      OTIO_SCHEMA: 'ExternalReference.1',
      name: m?.fileName ?? p.child.sha256.slice(0, 12),
      target_url: m?.fileName ?? `cutrecall://render/${p.child.sha256}`,
      ...(m ? { available_range: TR(0, mediaRate, m.frames) } : {}),
      metadata: { cutrecall: { artifactSha256: p.child.sha256 }, sha256: p.child.sha256 },
    };
  } else {
    const target = p.child.kind === 'unresolved' ? p.child.ref : p.child.kind === 'asset' ? `cutrecall://asset/${p.child.id}@${p.child.revision}` : `cutrecall://edit/${editKey(p.child as { id: string; revision: number })}`;
    warnings.push(`${p.label}: reference ${target} is not resolved in this campaign; exported without an identity`);
    ref = { OTIO_SCHEMA: 'ExternalReference.1', target_url: target, metadata: {} };
  }
  const rateRatio = div(mediaRate, e.rate);
  const { start, effects } = timing(p, rateRatio, `${p.label} (${p.occurrenceId})`, warnings);
  return {
    OTIO_SCHEMA: 'Clip.2',
    ...common,
    source_range: TR(value(start, `${p.label} start`, warnings), mediaRate, len, e.rate),
    effects,
    media_references: { DEFAULT_MEDIA: ref },
    active_media_reference_key: 'DEFAULT_MEDIA',
  };
}

/** Source start (in media frames) and time effects that make the importer rebuild this placement's mapping. */
function timing(p: Placement, rateRatio: Rational, what: string, warnings: string[]): { start: Rational; effects: Obj[] } {
  const m = p.mapping;
  const len = p.parentSpan.end - p.parentSpan.start;
  switch (m.kind) {
    case 'linear': {
      const k = div(m.r, rateRatio);
      if (eq(k, rat(1))) return { start: m.s0, effects: [] };
      const scalar = toNumber(k);
      if (![1, 2, 3, 4, 5, 8, 10, 25, 100, 1000, 1001].some((d) => Math.abs(scalar * d - Math.round(scalar * d)) < 1e-9)) warnings.push(`${what}: retime ×${k.num}/${k.den} cannot be written exactly as a time_scalar`);
      return { start: m.s0, effects: [{ OTIO_SCHEMA: 'LinearTimeWarp.1', name: 'Retime', effect_name: 'LinearTimeWarp', time_scalar: scalar, metadata: {} }] };
    }
    case 'reverse':
      if (!eq(rateRatio, rat(1))) warnings.push(`${what}: reverse playback of media at another rate re-imports as an unsupported mapping`);
      return { start: rat(m.end - len), effects: [{ OTIO_SCHEMA: 'LinearTimeWarp.1', name: 'Reverse', effect_name: 'LinearTimeWarp', time_scalar: -1, metadata: {} }] };
    case 'freeze':
      return { start: rat(m.frame), effects: [{ OTIO_SCHEMA: 'FreezeFrame.1', name: 'Freeze', effect_name: 'FreezeFrame', time_scalar: 0, metadata: {} }] };
    case 'unknown': {
      warnings.push(`${what}: unsupported time mapping (${m.reason}); exported as a TimeEffect so it still requires review`);
      const range = childRangeOf(p);
      return { start: rat(range?.start ?? 0), effects: [{ OTIO_SCHEMA: 'TimeEffect.1', name: 'Unsupported', effect_name: m.reason, metadata: {} }] };
    }
  }
}
