import type { Certainty, ChildRef, EditRevision, ImportWarning, Mapping, Placement, TrackRef } from './model.ts';
import { rat, rateFromNumber, framesFromNumber, convertFrames, div, eq, isInteger, floor, sub, add, mul, toString as ratStr, type Rational } from './rational.ts';
import { sha256Text } from './hash.ts';

/** Resolves a media reference to an identity. Never fetches the referenced path. */
export interface IdentityResolver {
  (ref: MediaRefInfo): ChildRef | null;
}

export interface MediaRefInfo {
  readonly clipName: string;
  readonly targetUrl?: string;
  readonly referenceName?: string;
  readonly metadata: Record<string, unknown>;
  readonly clipMetadata: Record<string, unknown>;
  readonly availableFrames?: number;
}

export interface OtioImportOptions {
  readonly editId?: string;
  readonly revision?: number;
  readonly label?: string;
  /** Confirmed mappings from a reference key (target URL or clip name) to an identity. */
  readonly confirmed?: Readonly<Record<string, ChildRef>>;
  /** Extra resolver, e.g. by SHA-256 against registered assets and manifests. */
  readonly resolve?: IdentityResolver;
  readonly maxBytes?: number;
  readonly maxDepth?: number;
  readonly maxItems?: number;
}

export interface ImportSummary {
  readonly rate: string;
  readonly duration: number;
  readonly tracks: number;
  readonly clips: number;
  readonly gaps: number;
  readonly transitions: number;
  readonly nestedStacks: number;
  readonly effects: Readonly<Record<string, number>>;
  readonly unresolved: number;
  readonly disabled: number;
  readonly startTimecodeFrames: number;
}

export type ImportResult =
  | { readonly ok: true; readonly root: EditRevision; readonly edits: readonly EditRevision[]; readonly warnings: readonly ImportWarning[]; readonly summary: ImportSummary }
  | { readonly ok: false; readonly errors: readonly ImportWarning[]; readonly warnings: readonly ImportWarning[] };

class ImportError extends Error {
  readonly warning: ImportWarning;
  constructor(warning: ImportWarning) {
    super(warning.message);
    this.warning = warning;
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** Own-property read: a key taken from the file can never reach Object.prototype. */
const ownGet = (o: object, k: string): unknown => (hasOwn(o, k) ? (o as Obj)[k] : undefined);

/** True only for a complete ChildRef of one of the four known kinds. */
function isChildRef(v: unknown): v is ChildRef {
  if (!isObj(v)) return false;
  const nonEmpty = (x: unknown): x is string => typeof x === 'string' && x.length > 0;
  switch (v['kind']) {
    case 'asset':
    case 'edit':
      return nonEmpty(v['id']) && typeof v['revision'] === 'number' && Number.isSafeInteger(v['revision']) && v['revision'] >= 1;
    case 'artifact':
      return nonEmpty(v['sha256']);
    case 'unresolved':
      return typeof v['ref'] === 'string' && (v['hint'] === undefined || typeof v['hint'] === 'string');
    default:
      return false;
  }
}

function schemaOf(o: Obj): [string, number] {
  const s = o['OTIO_SCHEMA'];
  if (typeof s !== 'string') return ['', 0];
  const [name, ver] = s.split('.');
  return [name ?? '', Number(ver ?? 0)];
}

interface Ctx {
  readonly opts: OtioImportOptions;
  readonly warnings: ImportWarning[];
  readonly edits: EditRevision[];
  readonly rate: Rational;
  readonly rootId: string;
  readonly revision: number;
  readonly sourceDigest: string;
  items: number;
  /** Effect-name counters live in a Map so a name such as "constructor" is just a key. */
  readonly effectCounts: Map<string, number>;
  readonly summary: { clips: number; gaps: number; transitions: number; nestedStacks: number; unresolved: number; disabled: number; tracks: number };
}

function fail(path: string, code: string, message: string): never {
  throw new ImportError({ code, message, path, severity: 'error' });
}

function warn(ctx: Ctx, path: string, code: string, message: string, severity: ImportWarning['severity'] = 'review'): void {
  ctx.warnings.push({ code, message, path, severity });
}

/** Read a RationalTime as exact frames at its own rate. */
function readTime(v: unknown, path: string): { frames: Rational; rate: Rational } {
  if (!isObj(v)) fail(path, 'time.invalid', 'Expected a RationalTime object');
  const rate = v['rate'], value = v['value'];
  if (typeof rate !== 'number' || typeof value !== 'number') fail(path, 'time.invalid', 'RationalTime needs numeric rate and value');
  let r: Rational;
  try {
    r = rateFromNumber(rate);
  } catch (e) {
    fail(`${path}.rate`, 'rate.invalid', (e as Error).message);
  }
  return { frames: framesFromNumber(value), rate: r };
}

function readRange(v: unknown, path: string): { start: Rational; duration: Rational; rate: Rational } | null {
  if (v === null || v === undefined) return null;
  if (!isObj(v)) fail(path, 'range.invalid', 'Expected a TimeRange object');
  const start = readTime(v['start_time'], `${path}.start_time`);
  const dur = readTime(v['duration'], `${path}.duration`);
  const d = convertFrames(dur.frames, dur.rate, start.rate);
  if (d.num < 0) fail(`${path}.duration`, 'range.negative', 'Negative duration');
  return { start: start.frames, duration: d, rate: start.rate };
}

/** Convert a duration in some rate to integer frames in the edit rate, warning when it is not whole. */
function toEditFrames(ctx: Ctx, value: Rational, from: Rational, path: string): number {
  const f = convertFrames(value, from, ctx.rate);
  if (!isInteger(f)) {
    warn(ctx, path, 'time.fractional', `Duration ${ratStr(f)} frames at ${ratStr(ctx.rate)} fps is not a whole frame; rounded down for placement and flagged`, 'review');
  }
  return floor(f);
}

export function importOtio(text: string, opts: OtioImportOptions = {}): ImportResult {
  const warnings: ImportWarning[] = [];
  const maxBytes = opts.maxBytes ?? 10 * 1024 * 1024;
  if (text.length > maxBytes) return { ok: false, errors: [{ code: 'size', path: '', message: `File is larger than ${maxBytes} bytes`, severity: 'error' }], warnings };
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [{ code: 'json', path: '', message: `Not valid JSON: ${(e as Error).message}`, severity: 'error' }], warnings };
  }
  try {
    if (!isObj(doc)) fail('', 'schema', 'Top level must be an OTIO object');
    const [schema] = schemaOf(doc);
    let tracks: Obj;
    let name = typeof doc['name'] === 'string' ? (doc['name'] as string) : 'timeline';
    let startTc = 0;
    if (schema === 'Timeline') {
      if (!isObj(doc['tracks'])) fail('tracks', 'schema', 'Timeline.tracks must be a Stack');
      tracks = doc['tracks'] as Obj;
      if (doc['global_start_time']) startTc = floor(readTime(doc['global_start_time'], 'global_start_time').frames);
    } else if (schema === 'Stack') tracks = doc;
    else fail('OTIO_SCHEMA', 'schema', `Expected Timeline.1 or Stack.1, found ${String(doc['OTIO_SCHEMA'])}`);
    // Prefer the timeline's declared global_start_time rate; fall back to the first range found.
    const rate = (doc['global_start_time'] ? readTime(doc['global_start_time'], 'global_start_time').rate : null) ?? detectRate(tracks, 'tracks');
    if (!rate) fail('tracks', 'rate.missing', 'No frame rate found in the timeline');
    const meta = isObj(doc['metadata']) ? (doc['metadata'] as Obj) : {};
    const cr = isObj(meta['cutrecall']) ? (meta['cutrecall'] as Obj) : {};
    const ctx: Ctx = {
      opts,
      warnings,
      edits: [],
      rate,
      rootId: opts.editId ?? slug(typeof cr['deliveryId'] === 'string' ? (cr['deliveryId'] as string) : name),
      revision: opts.revision ?? (typeof cr['version'] === 'number' ? (cr['version'] as number) : 1),
      sourceDigest: sha256Text(text),
      items: 0,
      effectCounts: new Map(),
      summary: { clips: 0, gaps: 0, transitions: 0, nestedStacks: 0, unresolved: 0, disabled: 0, tracks: 0 },
    };
    const root = buildStack(ctx, tracks, 'tracks', ctx.rootId, opts.label ?? name, 0, true, 'otio');
    const errors = warnings.filter((w) => w.severity === 'error');
    if (errors.length) return { ok: false, errors, warnings };
    return {
      ok: true,
      root,
      edits: ctx.edits,
      warnings,
      summary: { rate: ratStr(rate), duration: root.duration, ...ctx.summary, effects: Object.fromEntries(ctx.effectCounts), startTimecodeFrames: startTc },
    };
  } catch (e) {
    if (e instanceof ImportError) return { ok: false, errors: [e.warning], warnings };
    return { ok: false, errors: [{ code: 'internal', path: '', message: (e as Error).message, severity: 'error' }], warnings };
  }
}

function slug(s: string): string {
  return s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'timeline';
}

function detectRate(o: unknown, path: string, depth = 0): Rational | null {
  if (!isObj(o) || depth > 64) return null;
  for (const key of ['source_range', 'available_range']) {
    const r = o[key];
    if (isObj(r) && isObj(r['duration'])) return readTime(r['duration'], `${path}.${key}.duration`).rate;
  }
  const kids = o['children'];
  if (Array.isArray(kids)) for (let i = 0; i < kids.length; i++) {
    const r = detectRate(kids[i], `${path}.children[${i}]`, depth + 1);
    if (r) return r;
  }
  return null;
}

/** A Stack becomes an edit revision. Nested stacks become their own revisions with stable derived IDs. */
function buildStack(ctx: Ctx, stack: Obj, path: string, id: string, label: string, depth: number, isRoot: boolean, origin: EditRevision['origin']): EditRevision {
  const maxDepth = ctx.opts.maxDepth ?? 32;
  if (depth > maxDepth) fail(path, 'depth', `Nesting deeper than ${maxDepth}`);
  const children = stack['children'];
  if (!Array.isArray(children)) fail(`${path}.children`, 'schema', 'Stack.children must be an array');
  const placements: Placement[] = [];
  let duration = 0;
  const stackEnabled = stack['enabled'] !== false;
  children.forEach((t, ti) => {
    const tp = `${path}.children[${ti}]`;
    if (!isObj(t)) fail(tp, 'schema', 'Expected a Track or nested item');
    const [s] = schemaOf(t);
    if (s !== 'Track') {
      // A Stack may also directly hold clips or stacks; treat each as its own single-item layer.
      const fake: Obj = { OTIO_SCHEMA: 'Track.1', name: `layer ${ti + 1}`, kind: 'Video', children: [t], enabled: true };
      duration = Math.max(duration, buildTrack(ctx, fake, tp, id, ti, depth, stackEnabled, placements));
      return;
    }
    ctx.summary.tracks += isRoot ? 1 : 0;
    duration = Math.max(duration, buildTrack(ctx, t, tp, id, ti, depth, stackEnabled, placements));
  });
  const own = readRange(stack['source_range'], `${path}.source_range`);
  let finalPlacements = placements;
  if (own && isRoot) {
    // A trimmed root stack: shift and clip to the visible window.
    const start = floor(convertFrames(own.start, own.rate, ctx.rate));
    const len = toEditFrames(ctx, own.duration, own.rate, `${path}.source_range.duration`);
    finalPlacements = trimPlacements(placements, start, len);
    duration = len;
  }
  const edit: EditRevision = {
    id,
    revision: ctx.revision,
    label,
    rate: ctx.rate,
    duration,
    placements: finalPlacements,
    warnings: isRoot ? ctx.warnings : [],
    sourceDigest: ctx.sourceDigest,
    origin,
  };
  ctx.edits.push(edit);
  // Keep root first in the edit list.
  if (isRoot) ctx.edits.unshift(ctx.edits.pop()!);
  return edit;
}

function trimPlacements(ps: readonly Placement[], start: number, len: number): Placement[] {
  const out: Placement[] = [];
  for (const p of ps) {
    const lo = Math.max(p.parentSpan.start, start);
    const hi = Math.min(p.parentSpan.end, start + len);
    if (lo >= hi) continue;
    out.push({ ...p, parentSpan: { start: lo - start, end: hi - start }, mapping: advance(p.mapping, lo - p.parentSpan.start) });
  }
  return out;
}

/** Mapping for the same placement after dropping `by` frames from its head. */
function advance(m: Mapping, by: number): Mapping {
  if (by === 0) return m;
  switch (m.kind) {
    case 'linear':
      return { kind: 'linear', s0: add(m.s0, mul(rat(by), m.r)), r: m.r };
    case 'reverse':
      return { kind: 'reverse', end: m.end - by };
    default:
      return m;
  }
}

interface SeqItem {
  readonly kind: 'clip' | 'gap' | 'stack';
  readonly start: number;
  readonly len: number;
  readonly placement?: Placement;
}

function buildTrack(ctx: Ctx, track: Obj, path: string, editId: string, ti: number, depth: number, parentEnabled: boolean, out: Placement[]): number {
  const kind: TrackRef['kind'] = String(track['kind'] ?? 'Video').toLowerCase() === 'audio' ? 'audio' : 'video';
  const tref: TrackRef = { index: ti, name: typeof track['name'] === 'string' && track['name'] ? (track['name'] as string) : `${kind === 'video' ? 'V' : 'A'}${ti + 1}`, kind };
  const enabled = parentEnabled && track['enabled'] !== false;
  const children = track['children'];
  if (!Array.isArray(children)) fail(`${path}.children`, 'schema', 'Track.children must be an array');
  const firstOwn = out.length;
  let pos = 0;
  const seq: SeqItem[] = [];
  const pending: { index: number; inOff: number; outOff: number; path: string }[] = [];
  children.forEach((c, ci) => {
    const cp = `${path}.children[${ci}]`;
    if (++ctx.items > (ctx.opts.maxItems ?? 20000)) fail(cp, 'size', 'Too many timeline items');
    if (!isObj(c)) fail(cp, 'schema', 'Expected an OTIO item');
    const [s] = schemaOf(c);
    if (s === 'Transition') {
      ctx.summary.transitions++;
      const inOff = c['in_offset'] ? toEditFrames(ctx, readTime(c['in_offset'], `${cp}.in_offset`).frames, readTime(c['in_offset'], `${cp}.in_offset`).rate, `${cp}.in_offset`) : 0;
      const outOff = c['out_offset'] ? toEditFrames(ctx, readTime(c['out_offset'], `${cp}.out_offset`).frames, readTime(c['out_offset'], `${cp}.out_offset`).rate, `${cp}.out_offset`) : 0;
      pending.push({ index: seq.length, inOff, outOff, path: cp });
      return;
    }
    if (s === 'Gap') {
      ctx.summary.gaps++;
      const r = readRange(c['source_range'], `${cp}.source_range`);
      const len = r ? toEditFrames(ctx, r.duration, r.rate, `${cp}.source_range.duration`) : 0;
      seq.push({ kind: 'gap', start: pos, len });
      pos += len;
      return;
    }
    if (s === 'Clip') {
      const p = buildClip(ctx, c, cp, editId, tref, ti, ci, pos, enabled);
      if (p) {
        seq.push({ kind: 'clip', start: pos, len: p.parentSpan.end - p.parentSpan.start, placement: p });
        out.push(p);
        pos = p.parentSpan.end;
      }
      return;
    }
    if (s === 'Stack' || s === 'Track') {
      ctx.summary.nestedStacks++;
      const nestedId = `${editId}~${ti}.${ci}`;
      const inner = s === 'Stack' ? c : { OTIO_SCHEMA: 'Stack.1', children: [c], enabled: c['enabled'] };
      const nested = buildStack(ctx, inner as Obj, cp, nestedId, typeof c['name'] === 'string' && c['name'] ? (c['name'] as string) : 'Nested sequence', depth + 1, false, 'nested');
      // A nested Track's own source_range is already applied inside buildTrack; do not apply it twice.
      const r = s === 'Stack' ? readRange(c['source_range'], `${cp}.source_range`) : null;
      const startChild = r ? convertFrames(r.start, r.rate, ctx.rate) : rat(0);
      const len = r ? toEditFrames(ctx, r.duration, r.rate, `${cp}.source_range.duration`) : nested.duration;
      const { mapping, certainty, note } = timeMapping(ctx, c, cp, startChild, rat(1), len);
      const itemEnabled = enabled && c['enabled'] !== false;
      if (!itemEnabled) ctx.summary.disabled++;
      const p: Placement = {
        occurrenceId: `t${ti}.i${ci}`,
        label: nested.label,
        child: { kind: 'edit', id: nested.id, revision: nested.revision },
        parentSpan: { start: pos, end: pos + len },
        mapping,
        track: tref,
        enabled: itemEnabled,
        certainty,
        ...(note ? { note } : {}),
      };
      out.push(p);
      seq.push({ kind: 'stack', start: pos, len, placement: p });
      pos += len;
      return;
    }
    warn(ctx, cp, 'item.unsupported', `Unsupported item ${String(c['OTIO_SCHEMA'])} occupies unknown time; skipped`, 'review');
  });
  for (const t of pending) addTransitionHandles(ctx, seq, t, out, pos);
  const own = readRange(track['source_range'], `${path}.source_range`);
  if (own) {
    warn(ctx, `${path}.source_range`, 'track.trim', 'Track-level trim applied', 'info');
    const start = floor(convertFrames(own.start, own.rate, ctx.rate));
    const len = toEditFrames(ctx, own.duration, own.rate, `${path}.source_range.duration`);
    const mine = out.splice(firstOwn);
    out.push(...trimPlacements(mine, start, len));
    return len;
  }
  return pos;
}

/**
 * Transitions overlap neighbors without occupying track time. Frames inside the overlap
 * blend two sources, so the extra handle frames are recorded as 'uncertain' placements.
 */
function addTransitionHandles(ctx: Ctx, seq: SeqItem[], t: { index: number; inOff: number; outOff: number; path: string }, out: Placement[], trackEnd: number): void {
  const before = seq[t.index - 1];
  const after = seq[t.index];
  const cut = after ? after.start : before ? before.start + before.len : 0;
  warn(ctx, t.path, 'transition', `Transition at output ${cut} blends ${t.inOff}+${t.outOff} frames; blended frames need review`, 'review');
  // Handles are clipped to the track's own extent: a transition at either end cannot create frames outside it.
  const tailEnd = Math.min(cut + t.outOff, trackEnd);
  if (before?.placement && tailEnd > cut) {
    const p = before.placement;
    out.push({
      ...p,
      occurrenceId: `${p.occurrenceId}+tail`,
      parentSpan: { start: cut, end: tailEnd },
      mapping: advance(p.mapping, p.parentSpan.end - p.parentSpan.start),
      certainty: 'uncertain',
      note: 'transition handle after the cut',
    });
  }
  const headStart = Math.max(0, cut - t.inOff);
  if (after?.placement && headStart < cut) {
    const p = after.placement;
    out.push({
      ...p,
      occurrenceId: `${p.occurrenceId}+head`,
      parentSpan: { start: headStart, end: cut },
      mapping: advance(p.mapping, headStart - cut),
      certainty: 'uncertain',
      note: 'transition handle before the cut',
    });
  }
}

function buildClip(ctx: Ctx, c: Obj, path: string, editId: string, tref: TrackRef, ti: number, ci: number, pos: number, trackEnabled: boolean): Placement | null {
  ctx.summary.clips++;
  const clipName = typeof c['name'] === 'string' ? (c['name'] as string) : `clip ${ci + 1}`;
  const clipMeta = isObj(c['metadata']) ? (c['metadata'] as Obj) : {};
  let ref: Obj | null = null;
  let refPath = `${path}.media_reference`;
  if (isObj(c['media_references'])) {
    const key = typeof c['active_media_reference_key'] === 'string' ? (c['active_media_reference_key'] as string) : 'DEFAULT_MEDIA';
    const refs = c['media_references'] as Obj;
    const active = ownGet(refs, key);
    if (isObj(active)) ref = active;
    refPath = `${path}.media_references.${key}`;
  } else if (isObj(c['media_reference'])) ref = c['media_reference'] as Obj;
  const refMeta = ref && isObj(ref['metadata']) ? (ref['metadata'] as Obj) : {};
  const [refSchema] = ref ? schemaOf(ref) : ['MissingReference'];
  const avail = ref ? readRange(ref['available_range'], `${refPath}.available_range`) : null;
  const src = readRange(c['source_range'], `${path}.source_range`) ?? avail;
  if (!src) fail(`${path}.source_range`, 'clip.range', 'Clip has neither source_range nor available_range');
  const mediaRate = avail?.rate ?? src.rate;
  // Frame index into the media file, relative to its first frame (non-zero source origins are honored).
  let startInMedia = convertFrames(src.start, src.rate, mediaRate);
  if (avail) startInMedia = sub(startInMedia, convertFrames(avail.start, avail.rate, mediaRate));
  else if (src.start.num !== 0) warn(ctx, `${refPath}.available_range`, 'origin.unknown', `Clip "${clipName}" has no available_range, so its source origin is assumed to be 0`, 'review');
  const len = toEditFrames(ctx, src.duration, src.rate, `${path}.source_range.duration`);
  const availFrames = avail ? floor(convertFrames(avail.duration, avail.rate, mediaRate)) : undefined;

  if (refSchema === 'GeneratorReference') {
    warn(ctx, refPath, 'generator', `Clip "${clipName}" is generated (no source footage)`, 'info');
    return null;
  }
  const targetUrl = ref && typeof ref['target_url'] === 'string' ? (ref['target_url'] as string) : ref && typeof ref['target_url_base'] === 'string' ? (ref['target_url_base'] as string) : undefined;
  const info: MediaRefInfo = {
    clipName,
    ...(targetUrl ? { targetUrl } : {}),
    ...(ref && typeof ref['name'] === 'string' ? { referenceName: ref['name'] as string } : {}),
    metadata: refMeta,
    clipMetadata: clipMeta,
    ...(availFrames !== undefined ? { availableFrames: availFrames } : {}),
  };
  const child = identify(ctx, info);
  if (child.kind === 'unresolved') {
    ctx.summary.unresolved++;
    warn(ctx, refPath, 'identity.unresolved', `"${clipName}" (${targetUrl ?? 'no path'}) has no verified identity: Review required`, 'review');
  }
  // Rate conversion between media and edit: one edit frame advances mediaRate/editRate media frames.
  const rateRatio = div(mediaRate, ctx.rate);
  const { mapping, certainty, note } = timeMapping(ctx, c, path, startInMedia, rateRatio, len);
  if (!eq(rateRatio, rat(1))) warn(ctx, path, 'rate.conform', `"${clipName}" is ${ratStr(mediaRate)} fps in a ${ratStr(ctx.rate)} fps edit; sampled at floor(t × rate)`, 'info');
  const enabled = trackEnabled && c['enabled'] !== false;
  if (!enabled) ctx.summary.disabled++;
  const cr = isObj(clipMeta['cutrecall']) ? (clipMeta['cutrecall'] as Obj) : {};
  const shared = typeof cr['sharedEditId'] === 'string' ? (cr['sharedEditId'] as string) : undefined;
  return {
    occurrenceId: typeof cr['occurrenceId'] === 'string' ? (cr['occurrenceId'] as string) : `t${ti}.i${ci}`,
    label: clipName,
    child,
    parentSpan: { start: pos, end: pos + len },
    mapping,
    track: tref,
    enabled,
    certainty,
    ...(shared ? { sharedEditId: shared } : {}),
    ...(note ? { note } : {}),
  };
}

function identify(ctx: Ctx, info: MediaRefInfo): ChildRef {
  for (const key of [info.targetUrl, info.clipName].filter((k): k is string => !!k)) {
    const confirmed = ctx.opts.confirmed;
    const c = confirmed && typeof confirmed === 'object' ? ownGet(confirmed, key) : undefined;
    if (isChildRef(c)) return c;
  }
  const ext = ctx.opts.resolve?.(info);
  if (isChildRef(ext)) return ext;
  // Optional explicit identity, written by CutRecall exports. Ordinary OTIO files work without it.
  const cr = isObj(info.metadata['cutrecall']) ? (info.metadata['cutrecall'] as Obj) : {};
  if (typeof cr['artifactSha256'] === 'string') return { kind: 'artifact', sha256: cr['artifactSha256'] as string };
  if (typeof cr['assetId'] === 'string') return { kind: 'asset', id: cr['assetId'] as string, revision: typeof cr['revision'] === 'number' ? (cr['revision'] as number) : 1 };
  return { kind: 'unresolved', ref: info.targetUrl ?? info.clipName, hint: info.clipName };
}

const EFFECT_FREEZE = new Set(['FreezeFrame']);

function timeMapping(ctx: Ctx, item: Obj, path: string, start: Rational, rateRatio: Rational, len: number): { mapping: Mapping; certainty: Certainty; note?: string } {
  const effects = Array.isArray(item['effects']) ? (item['effects'] as unknown[]) : [];
  let scalar: Rational = rat(1);
  let reverse = false;
  let freeze = false;
  let unknown: string | null = null;
  effects.forEach((e, ei) => {
    if (!isObj(e)) return;
    const [s] = schemaOf(e);
    // Generic Effect.1 objects carry their meaning in effect_name.
    const name = s && s !== 'Effect' ? s : String(e['effect_name'] ?? 'effect');
    ctx.effectCounts.set(name, (ctx.effectCounts.get(name) ?? 0) + 1);
    const ep = `${path}.effects[${ei}]`;
    if (EFFECT_FREEZE.has(s)) freeze = true;
    else if (s === 'LinearTimeWarp') {
      const k = e['time_scalar'];
      if (typeof k !== 'number' || !Number.isFinite(k)) unknown = 'LinearTimeWarp without a numeric time_scalar';
      else if (k === 0) freeze = true;
      else if (k === -1) reverse = !reverse;
      else if (k > 0) {
        try {
          scalar = mul(scalar, rateFromScalar(k));
        } catch {
          unknown = `time_scalar ${k} is not an exact rational`;
        }
      } else unknown = `reverse retime ×${k}`;
    } else if (s === 'TimeEffect' || /time|speed|ramp|warp|freeze|retime|remap|reverse/i.test(name)) {
      unknown = `${name} time effect`;
      warn(ctx, ep, 'effect.time.unknown', `${name} changes timing in an unsupported way; the whole clip needs review`, 'review');
    } else {
      warn(ctx, ep, 'effect.picture', `${name} may alter pixels but does not remove footage; exposure unchanged`, 'info');
    }
  });
  if (unknown) return { mapping: { kind: 'unknown', reason: unknown }, certainty: 'uncertain', note: unknown };
  const r = mul(scalar, rateRatio);
  if (freeze) return { mapping: { kind: 'freeze', frame: floor(start) }, certainty: 'exact', note: 'freeze frame' };
  if (reverse) {
    if (!eq(r, rat(1)) || !isInteger(start)) return { mapping: { kind: 'unknown', reason: 'reverse with retime or rate change' }, certainty: 'uncertain', note: 'reverse with retime' };
    return { mapping: { kind: 'reverse', end: start.num + len }, certainty: 'exact', note: 'reverse 1×' };
  }
  return { mapping: { kind: 'linear', s0: start, r }, certainty: 'exact' };
}

function rateFromScalar(k: number): Rational {
  for (const den of [1, 2, 3, 4, 5, 8, 10, 25, 100, 1000, 1001]) {
    const n = k * den;
    if (Math.abs(n - Math.round(n)) < 1e-9) return rat(Math.round(n), den);
  }
  throw new RangeError('inexact');
}
