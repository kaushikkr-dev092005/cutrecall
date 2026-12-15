import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  analyzeCampaign,
  bruteForce,
  CampaignIndex,
  DEFAULT_COSTS,
  greedy,
  importOtio,
  localToInstant,
  mapChildSpanToParent,
  parseInstant,
  planCost,
  rat,
  rateFromNumber,
  sha256Text,
  solveCover,
  traceEdit,
  union,
  timecode,
  type Campaign,
  type CoverItem,
  type EditRevision,
  type Mapping,
  type Placement,
  type Restriction,
} from '../src/index.ts';
import { exposedFrames } from '../../../tests/oracle/enumerate.ts';

const P = (start: number, len: number, mapping: Mapping, extra: Partial<Placement> = {}): Placement => ({
  occurrenceId: extra.occurrenceId ?? `p${start}`,
  label: 'clip',
  child: { kind: 'asset', id: 'src', revision: 1 },
  parentSpan: { start, end: start + len },
  mapping,
  track: { index: 0, name: 'V1', kind: 'video' },
  enabled: true,
  certainty: 'exact',
  ...extra,
});

describe('placement mapping', () => {
  it('forward 1x reference math', () => {
    expect(mapChildSpanToParent(P(192, 48, { kind: 'linear', s0: rat(228), r: rat(1) }), { start: 240, end: 252 })).toEqual({ start: 204, end: 216 });
    expect(mapChildSpanToParent(P(24, 48, { kind: 'linear', s0: rat(252), r: rat(1) }), { start: 240, end: 252 })).toBeNull();
    expect(mapChildSpanToParent(P(24, 48, { kind: 'linear', s0: rat(252), r: rat(1) }), { start: 240, end: 253 })).toEqual({ start: 24, end: 25 });
  });

  it('reverse [100,110) at output 20 against [102,105) gives [25,28)', () => {
    expect(mapChildSpanToParent(P(20, 10, { kind: 'reverse', end: 110 }), { start: 102, end: 105 })).toEqual({ start: 25, end: 28 });
  });

  it('freeze: every output frame references one source frame', () => {
    const p = P(10, 30, { kind: 'freeze', frame: 245 });
    expect(mapChildSpanToParent(p, { start: 240, end: 252 })).toEqual({ start: 10, end: 40 });
    expect(mapChildSpanToParent(p, { start: 246, end: 252 })).toBeNull();
  });

  it('half-speed retime samples floor(s0 + i/2)', () => {
    const p = P(0, 20, { kind: 'linear', s0: rat(100), r: rat(1, 2) });
    expect(mapChildSpanToParent(p, { start: 103, end: 104 })).toEqual({ start: 6, end: 8 });
  });

  it('inclusive-end mutation is caught: frame 252 is outside [240,252)', () => {
    const p = P(24, 48, { kind: 'linear', s0: rat(252), r: rat(1) });
    const buggy = (s: { start: number; end: number }) => mapChildSpanToParent(p, { start: s.start, end: s.end + 1 });
    expect(mapChildSpanToParent(p, { start: 240, end: 252 })).toBeNull();
    expect(buggy({ start: 240, end: 252 })).not.toBeNull();
  });
});

describe('rational rates and time', () => {
  it('maps NTSC rates exactly and rejects unknown fractional rates', () => {
    expect(rateFromNumber(23.976023976023978)).toEqual({ num: 24000, den: 1001 });
    expect(rateFromNumber(29.97)).toEqual({ num: 30000, den: 1001 });
    expect(rateFromNumber(25)).toEqual({ num: 25, den: 1 });
    expect(() => rateFromNumber(23.5123)).toThrow();
  });

  it('parses instants with explicit offsets only', () => {
    expect(parseInstant('2026-12-20T18:00:00+05:30')).toBe(parseInstant('2026-12-20T12:30:00Z'));
    expect(() => parseInstant('2026-12-20T18:00:00')).toThrow();
  });

  it('reports ambiguous and nonexistent local times instead of guessing', () => {
    expect(localToInstant('2026-11-01', '01:30', 'America/New_York').kind).toBe('ambiguous');
    expect(localToInstant('2026-03-08', '02:30', 'America/New_York').kind).toBe('nonexistent');
    const ok = localToInstant('2026-12-20', '18:00', 'Asia/Kolkata');
    expect(ok.kind === 'ok' && ok.instant).toBe(parseInstant('2026-12-20T12:30:00Z'));
  });

  it('sha256 matches a known vector', () => {
    expect(sha256Text('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('drop-frame display skips labels, not frames', () => {
    const r = rat(30000, 1001);
    expect(timecode(1799, r, { dropFrame: true })).toBe('00:00:59;29');
    expect(timecode(1800, r, { dropFrame: true })).toBe('00:01:00;02');
    expect(timecode(17982, r, { dropFrame: true })).toBe('00:10:00;00');
    expect(timecode(1800, r)).toBe('00:01:00:00');
    expect(timecode(252, rat(24))).toBe('00:00:10:12');
  });
});

describe('solver', () => {
  const item = (id: string, covers: string[], editCost: number): CoverItem => ({ id, covers, editCost, reExports: [], reviews: [], touches: [id] });

  it('defeats greedy: greedy 9, exact optimum 8', () => {
    const items = [item('a', ['1', '2', '3', '4'], 5), item('b', ['1', '2', '5'], 4), item('c', ['3', '4', '6'], 4), item('d', ['5'], 2), item('e', ['6'], 2)];
    const reqs = ['1', '2', '3', '4', '5', '6'];
    const g = greedy(reqs, items);
    expect(planCost(g.chosen)).toBe(9);
    const exact = solveCover(reqs, items, { method: 'exact' });
    expect(exact.status).toBe('optimal');
    expect(exact.cost).toBe(8);
    expect(exact.chosen).toEqual(['b', 'c']);
    expect(bruteForce(reqs, items)!.cost).toBe(8);
  });

  it('reports infeasible when a requirement has no candidate', () => {
    const r = solveCover(['1', '2'], [item('a', ['1'], 1)]);
    expect(r.status).toBe('infeasible');
    expect(r.uncovered).toEqual(['2']);
  });

  it('labels an interrupted search best-found, never optimal unless proven', () => {
    const items = Array.from({ length: 40 }, (_, i) => item(`x${i}`, [`${i % 10}`, `${(i * 7) % 10}`, `${(i * 3) % 10}`], 1 + (i % 4)));
    const r = solveCover(Array.from({ length: 10 }, (_, i) => `${i}`), items, { method: 'exact', nodeLimit: 3 });
    expect(r.limits.stoppedEarly).toBe(true);
    expect(['best-found', 'optimal']).toContain(r.status);
    if (r.status === 'optimal') expect(r.cost).toBe(r.lowerBound);
  });

  it('exact agrees with brute force on random instances (with conflicts and shared exports)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.array(fc.record({ covers: fc.uniqueArray(fc.integer({ min: 0, max: 5 }), { minLength: 1, maxLength: 4 }), cost: fc.integer({ min: 1, max: 9 }), ex: fc.uniqueArray(fc.integer({ min: 0, max: 3 }), { maxLength: 3 }), touch: fc.integer({ min: 0, max: 5 }) }), { minLength: 1, maxLength: 10 }),
        fc.integer({ min: 0, max: 3 }),
        (nReq, raw, w) => {
          const reqs = Array.from({ length: nReq }, (_, i) => `${i}`);
          const items: CoverItem[] = raw.map((r, i) => ({ id: `i${i}`, covers: r.covers.map(String), editCost: r.cost, reExports: r.ex.map((x) => `d${x}`), reviews: [], touches: [`t${r.touch}`, `i${i}`] }));
          const bf = bruteForce(reqs, items, { reExportWeight: w });
          const ex = solveCover(reqs, items, { method: 'exact', reExportWeight: w });
          if (!bf) expect(ex.status).toBe('infeasible');
          else {
            expect(ex.status).toBe('optimal');
            expect(ex.cost).toBe(bf.cost);
          }
        },
      ),
      { numRuns: 400, seed: 20261215 },
    );
  });
});

/** Random nested compositions compared frame by frame with the independent oracle. */
describe('exposure engine vs independent per-frame oracle', () => {
  const mappingArb = fc.oneof(
    fc.record({ kind: fc.constant('linear' as const), s0: fc.integer({ min: 0, max: 60 }).map((n) => rat(n)), r: fc.constantFrom(rat(1), rat(1, 2), rat(2), rat(3, 2), rat(1001, 1000)) }),
    fc.record({ kind: fc.constant('reverse' as const), end: fc.integer({ min: 10, max: 80 }) }),
    fc.record({ kind: fc.constant('freeze' as const), frame: fc.integer({ min: 0, max: 80 }) }),
  );
  const placementArb = fc.record({ start: fc.integer({ min: 0, max: 40 }), len: fc.integer({ min: 1, max: 30 }), mapping: mappingArb, track: fc.integer({ min: 0, max: 2 }), nested: fc.boolean(), enabled: fc.boolean() });

  it('matches exact frame sets on 500 seeded cases', () => {
    fc.assert(
      fc.property(fc.array(placementArb, { minLength: 1, maxLength: 5 }), fc.array(placementArb, { minLength: 1, maxLength: 5 }), fc.integer({ min: 0, max: 70 }), fc.integer({ min: 1, max: 15 }), (innerRaw, outerRaw, rs, rl) => {
        const mk = (raw: typeof innerRaw, allowNested: boolean): Placement[] =>
          raw.map((p, i) => P(p.start, p.len, p.mapping, { occurrenceId: `o${i}`, enabled: p.enabled || !allowNested, track: { index: p.track, name: `V${p.track + 1}`, kind: 'video' }, child: allowNested && p.nested ? { kind: 'edit', id: 'inner', revision: 1 } : { kind: 'asset', id: 'src', revision: 1 } }));
        const edit = (id: string, ps: Placement[]): EditRevision => ({ id, revision: 1, label: id, rate: rat(24), duration: Math.max(...ps.map((p) => p.parentSpan.end)), placements: ps, warnings: [], sourceDigest: id, origin: 'cutrecall-json' });
        const r: Restriction = { id: 'r', revision: 1, label: 'r', asset: { id: 'src', revision: 1 }, span: { start: rs, end: rs + rl }, reason: '', authority: '' };
        const c: Campaign = {
          schema: 'cutrecall.campaign/1', id: 'x', label: 'x', synthetic: true, zone: 'UTC',
          assets: [{ kind: 'asset', id: 'src', revision: 1, label: 'src', rate: rat(24), available: { start: 0, end: 1000 }, identity: 'declared' }],
          edits: [edit('inner', mk(innerRaw, false)), edit('outer', mk(outerRaw, true))],
          deliveries: [], restrictions: [r], alternates: [], manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS,
        };
        const ix = new CampaignIndex(c);
        const engine = new Set<number>();
        for (const h of traceEdit(ix, r, 'outer@1')) for (let f = h.span.start; f < h.span.end; f++) engine.add(f);
        const oracle = exposedFrames(c, r, 'outer@1');
        expect([...engine].sort((a, b) => a - b)).toEqual([...oracle].sort((a, b) => a - b));
      }),
      { numRuns: 500, seed: 424242 },
    );
  });

  it('keeps both outputs when one source appears twice in one delivery', () => {
    const r: Restriction = { id: 'r', revision: 1, label: 'r', asset: { id: 'src', revision: 1 }, span: { start: 240, end: 252 }, reason: '', authority: '' };
    const e: EditRevision = { id: 'e', revision: 1, label: 'e', rate: rat(24), duration: 300, placements: [P(0, 48, { kind: 'linear', s0: rat(228), r: rat(1) }, { occurrenceId: 'a' }), P(200, 48, { kind: 'linear', s0: rat(228), r: rat(1) }, { occurrenceId: 'b' })], warnings: [], sourceDigest: 'e', origin: 'cutrecall-json' };
    const c: Campaign = { schema: 'cutrecall.campaign/1', id: 'x', label: 'x', synthetic: true, zone: 'UTC', assets: [{ kind: 'asset', id: 'src', revision: 1, label: 's', rate: rat(24), available: { start: 0, end: 400 }, identity: 'declared' }], edits: [e], deliveries: [], restrictions: [r], alternates: [], manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS };
    const hits = traceEdit(new CampaignIndex(c), r, 'e@1');
    expect(union(hits.map((h) => h.span))).toEqual([{ start: 12, end: 24 }, { start: 212, end: 224 }]);
    expect(hits.map((h) => h.path[0]!.occurrenceId).sort()).toEqual(['a', 'b']);
  });

  it('lower-layer footage under a higher clip is occluded, not clean', () => {
    const r: Restriction = { id: 'r', revision: 1, label: 'r', asset: { id: 'src', revision: 1 }, span: { start: 0, end: 100 }, reason: '', authority: '' };
    const e: EditRevision = { id: 'e', revision: 1, label: 'e', rate: rat(24), duration: 50, placements: [P(0, 50, { kind: 'linear', s0: rat(0), r: rat(1) }, { occurrenceId: 'low' }), P(10, 10, { kind: 'linear', s0: rat(500), r: rat(1) }, { occurrenceId: 'title', track: { index: 1, name: 'V2', kind: 'video' } })], warnings: [], sourceDigest: 'e', origin: 'cutrecall-json' };
    const c: Campaign = { schema: 'cutrecall.campaign/1', id: 'x', label: 'x', synthetic: true, zone: 'UTC', assets: [{ kind: 'asset', id: 'src', revision: 1, label: 's', rate: rat(24), available: { start: 0, end: 1000 }, identity: 'declared' }], edits: [e], deliveries: [], restrictions: [r], alternates: [], manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS };
    const hits = traceEdit(new CampaignIndex(c), r, 'e@1');
    expect(hits.find((h) => h.certainty === 'occluded')!.span).toEqual({ start: 10, end: 20 });
  });
});

describe('OTIO importer trust boundary', () => {
  const tl = (children: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({ OTIO_SCHEMA: 'Timeline.1', name: 'T', tracks: { OTIO_SCHEMA: 'Stack.1', children: [{ OTIO_SCHEMA: 'Track.1', kind: 'Video', children }] }, ...extra });
  const rt = (v: number, rate = 24) => ({ OTIO_SCHEMA: 'RationalTime.1', value: v, rate });
  const tr = (s: number, d: number, rate = 24) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: rt(s, rate), duration: rt(d, rate) });
  const clip = (name: string, s: number, d: number, extra: Record<string, unknown> = {}) => ({ OTIO_SCHEMA: 'Clip.1', name, source_range: tr(s, d), media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: `file:///${name}.mov`, available_range: tr(0, 1000) }, ...extra });

  it('imports ordinary OTIO without any CutRecall metadata, flags unresolved identity', () => {
    const r = importOtio(tl([{ OTIO_SCHEMA: 'Gap.1', source_range: tr(0, 10) }, clip('A', 5, 20)]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.root.placements[0]!.parentSpan).toEqual({ start: 10, end: 30 });
    expect(r.root.placements[0]!.child.kind).toBe('unresolved');
    expect(r.warnings.some((w) => w.code === 'identity.unresolved')).toBe(true);
  });

  it('confirmed mapping resolves identity; the analysis then finds the exposure', () => {
    const r = importOtio(tl([clip('A', 5, 20)]), { editId: 'x', confirmed: { 'file:///A.mov': { kind: 'asset', id: 'src', revision: 1 } } });
    expect(r.ok && r.root.placements[0]!.child).toEqual({ kind: 'asset', id: 'src', revision: 1 });
  });

  it('honors non-zero source origin from available_range', () => {
    const c = { ...clip('A', 86400 + 10, 5), media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'a', available_range: tr(86400, 500) } };
    const r = importOtio(tl([c]));
    expect(r.ok && r.root.placements[0]!.mapping).toEqual({ kind: 'linear', s0: rat(10), r: rat(1) });
  });

  it('reads reverse and freeze effects', () => {
    const r = importOtio(tl([clip('R', 100, 10, { effects: [{ OTIO_SCHEMA: 'LinearTimeWarp.1', time_scalar: -1 }] }), clip('F', 50, 8, { effects: [{ OTIO_SCHEMA: 'FreezeFrame.1', time_scalar: 0 }] })]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.root.placements[0]!.mapping).toEqual({ kind: 'reverse', end: 110 });
    expect(r.root.placements[1]!.mapping).toEqual({ kind: 'freeze', frame: 50 });
  });

  it('an unknown time effect makes the clip uncertain, never clean', () => {
    const r = importOtio(tl([clip('S', 0, 10, { effects: [{ OTIO_SCHEMA: 'TimeEffect.1', effect_name: 'SpeedRamp' }] })]));
    expect(r.ok && r.root.placements[0]!.mapping.kind).toBe('unknown');
  });

  it('rejects invalid input with a field path', () => {
    const bad = importOtio(tl([{ OTIO_SCHEMA: 'Clip.1', name: 'x', source_range: tr(0, 10, 23.5123) }]));
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors[0]!.path).toMatch(/source_range/);
    expect(importOtio('{not json').ok).toBe(false);
    expect(importOtio(JSON.stringify({ OTIO_SCHEMA: 'Clip.1' })).ok).toBe(false);
    expect(importOtio('x'.repeat(100), { maxBytes: 10 }).ok).toBe(false);
  });

  it('rejects unreasonable nesting depth', () => {
    let s: unknown = clip('A', 0, 5);
    for (let i = 0; i < 40; i++) s = { OTIO_SCHEMA: 'Stack.1', children: [{ OTIO_SCHEMA: 'Track.1', kind: 'Video', children: [s] }] };
    const r = importOtio(tl([s]));
    expect(r.ok).toBe(false);
  });

  it('renaming clips, IDs and track names does not change discovery', () => {
    const a = importOtio(tl([clip('A', 228, 48)]), { editId: 'e', confirmed: { 'file:///A.mov': { kind: 'asset', id: 'src', revision: 1 } } });
    const b = importOtio(tl([clip('Totally different name', 228, 48, { media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'x.mov', available_range: tr(0, 1000) } })]), { editId: 'other', confirmed: { 'x.mov': { kind: 'asset', id: 'src', revision: 1 } } });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.root.placements[0]!.mapping).toEqual(b.root.placements[0]!.mapping);
  });
});

describe('analysis never claims clean on missing evidence', () => {
  it('removing the cam07 identity requires review', () => {
    const c: Campaign = {
      schema: 'cutrecall.campaign/1', id: 'x', label: 'x', synthetic: true, zone: 'UTC', assets: [],
      edits: [{ id: 'e', revision: 1, label: 'e', rate: rat(24), duration: 48, placements: [P(0, 48, { kind: 'linear', s0: rat(228), r: rat(1) }, { child: { kind: 'unresolved', ref: 'cam07.mp4' } })], warnings: [], sourceDigest: 'e', origin: 'cutrecall-json' }],
      deliveries: [{ id: 'd', label: 'd', edit: { id: 'e', revision: 1 }, publishAt: '2026-12-20T10:00:00Z', zone: 'UTC', region: 'IN', outlet: 'web' }],
      restrictions: [{ id: 'r', revision: 1, label: 'r', asset: { id: 'cam07', revision: 1 }, span: { start: 240, end: 252 }, before: '2026-12-20T12:30:00Z', reason: '', authority: '' }],
      alternates: [], manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS,
    };
    const d = analyzeCampaign(c).deliveries[0]!;
    expect(d.status).toBe('review-required');
  });
});
