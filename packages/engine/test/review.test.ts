/** Regression tests for defects found by an independent adversarial review (2026-12-15). */
import { describe, expect, it } from 'vitest';
import {
  analyzeCampaign,
  applyChanges,
  CampaignIndex,
  DEFAULT_COSTS,
  importOtio,
  parseInstant,
  planRepairs,
  rat,
  resolveFrame,
  solveCover,
  bruteForce,
  traceEdit,
  type Campaign,
  type CoverItem,
  type EditRevision,
  type Placement,
  type Restriction,
} from '../src/index.ts';

const rt = (v: number, rate = 24) => ({ OTIO_SCHEMA: 'RationalTime.1', value: v, rate });
const tr = (s: number, d: number, rate = 24) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: rt(s, rate), duration: rt(d, rate) });
const clip = (name: string, s: number, d: number, extra: Record<string, unknown> = {}) => ({ OTIO_SCHEMA: 'Clip.1', name, source_range: tr(s, d), media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: `${name}.mov`, available_range: tr(0, 1000) }, ...extra });
const tl = (children: unknown[]) => JSON.stringify({ OTIO_SCHEMA: 'Timeline.1', name: 'T', tracks: { OTIO_SCHEMA: 'Stack.1', children: [{ OTIO_SCHEMA: 'Track.1', kind: 'Video', children }] } });
const asset = (id: string) => ({ kind: 'asset' as const, id, revision: 1, label: id, rate: rat(24), available: { start: 0, end: 1000 }, identity: 'declared' as const });
const R = (id: string, s: number, e: number, extra: Partial<Restriction> = {}): Restriction => ({ id: `r-${id}`, revision: 1, label: 'r', asset: { id, revision: 1 }, span: { start: s, end: e }, reason: '', authority: '', ...extra });
const camp = (edits: EditRevision[], restrictions: Restriction[], ids: string[], extra: Partial<Campaign> = {}): Campaign => ({
  schema: 'cutrecall.campaign/1', id: 'x', label: 'x', synthetic: true, zone: 'UTC', assets: ids.map(asset), edits,
  deliveries: [{ id: 'd', label: 'd', edit: { id: edits[0]!.id, revision: edits[0]!.revision }, publishAt: '2026-06-01T10:00:00Z', zone: 'UTC', region: 'GB', outlet: 'web' }],
  restrictions, alternates: [], manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS, ...extra,
});
const confirmed = (...ids: string[]) => Object.fromEntries(ids.map((x) => [`${x}.mov`, { kind: 'asset' as const, id: x, revision: 1 }]));

describe('adversarial review regressions', () => {
  it('1. a nested Track source_range is applied once', () => {
    const nested = { OTIO_SCHEMA: 'Track.1', kind: 'Video', source_range: tr(10, 20), children: [clip('B', 0, 40)] };
    const r = importOtio(tl([clip('A', 0, 5), nested]), { editId: 'e', confirmed: confirmed('A', 'B') });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const c = camp([...r.edits], [R('B', 10, 20)], ['A', 'B']);
    const ix = new CampaignIndex(c);
    const t = resolveFrame(ix, 'e@1', 5);
    expect(t.kind === 'asset' && t.frame).toBe(10);
    expect(analyzeCampaign(c).deliveries[0]!.affectedSpans).toEqual([{ start: 5, end: 15 }]);
  });

  it('2. transition handles are clipped to the track', () => {
    const tx = { OTIO_SCHEMA: 'Transition.1', in_offset: rt(4), out_offset: rt(4) };
    for (const children of [[tx, clip('A', 10, 10)], [clip('A', 10, 10), tx]]) {
      const r = importOtio(tl(children), { editId: 'e', confirmed: confirmed('A') });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      for (const p of r.root.placements) {
        expect(p.parentSpan.start).toBeGreaterThanOrEqual(0);
        expect(p.parentSpan.end).toBeLessThanOrEqual(r.root.duration);
      }
    }
  });

  it('3. a generic Effect.1 time effect forces review', () => {
    const r = importOtio(tl([clip('A', 0, 10, { effects: [{ OTIO_SCHEMA: 'Effect.1', effect_name: 'TimeRemap' }] })]), { editId: 'e', confirmed: confirmed('A') });
    expect(r.ok && r.root.placements[0]!.mapping.kind).toBe('unknown');
  });

  it('4. a transparent region of an upper nested edit does not hide lower tracks', () => {
    const P = (occ: string, child: Placement['child'], s: number, len: number, track: number, s0 = 0): Placement => ({ occurrenceId: occ, label: occ, child, parentSpan: { start: s, end: s + len }, mapping: { kind: 'linear', s0: rat(s0), r: rat(1) }, track: { index: track, name: `V${track + 1}`, kind: 'video' }, enabled: true, certainty: 'exact' });
    const n: EditRevision = { id: 'n', revision: 1, label: 'n', rate: rat(24), duration: 10, placements: [P('y', { kind: 'asset', id: 'Y', revision: 1 }, 0, 5, 0)], warnings: [], sourceDigest: 'n', origin: 'nested' };
    const root: EditRevision = { id: 'root', revision: 1, label: 'root', rate: rat(24), duration: 10, placements: [P('x', { kind: 'asset', id: 'X', revision: 1 }, 0, 10, 0), P('n', { kind: 'edit', id: 'n', revision: 1 }, 0, 10, 1)], warnings: [], sourceDigest: 'r', origin: 'cutrecall-json' };
    const c = camp([root, n], [R('X', 0, 10)], ['X', 'Y']);
    const ix = new CampaignIndex(c);
    const hits = traceEdit(ix, c.restrictions[0]!, 'root@1');
    expect(hits.find((h) => h.certainty === 'exact')!.span).toEqual({ start: 5, end: 10 });
    expect(hits.find((h) => h.certainty === 'occluded')!.span).toEqual({ start: 0, end: 5 });
    const t = resolveFrame(ix, 'root@1', 7);
    expect(t.kind === 'asset' && t.asset).toBe('X@1');
    expect(analyzeCampaign(c).deliveries[0]!.status).toBe('hold');
  });

  it('5. auto mode never reports an incomplete greedy cover as found', () => {
    const it_ = (id: string, covers: string[], editCost: number, touches: string[]): CoverItem => ({ id, covers, editCost, reExports: [], reviews: [], touches });
    const items = [it_('c1', ['q0', 'q1'], 1, ['p']), it_('c2', ['q2'], 1, ['p']), it_('c3', ['q0'], 2, ['c3']), it_('c4', ['q1'], 2, ['c4']), ...Array.from({ length: 60 }, (_, i) => it_(`f${i}`, ['z'], 1, [`f${i}`]))];
    const reqs = ['q0', 'q1', 'q2'];
    const r = solveCover(reqs, items);
    expect(r.uncovered).toEqual([]);
    expect(r.cost).toBe(5);
    expect(r.chosen).toEqual(['c2', 'c3', 'c4']);
    const g = solveCover(reqs, items, { method: 'greedy' });
    expect(g.status).toBe('no-plan-found');
    expect(g.uncovered).toEqual(['q2']);
    const small = items.slice(0, 4);
    expect(bruteForce(reqs, small)!.cost).toBe(5);
    const stopped = solveCover(reqs, small, { method: 'exact', nodeLimit: 1 });
    expect(stopped.status).not.toBe('infeasible');
  });

  it('6-7. trims are not offered on nested edits, and keep trailing gaps', () => {
    const P = (occ: string, id: string, s: number, len: number): Placement => ({ occurrenceId: occ, label: occ, child: { kind: 'asset', id, revision: 1 }, parentSpan: { start: s, end: s + len }, mapping: { kind: 'linear', s0: rat(0), r: rat(1) }, track: { index: 0, name: 'V1', kind: 'video' }, enabled: true, certainty: 'exact' });
    const n: EditRevision = { id: 'n', revision: 1, label: 'n', rate: rat(24), duration: 20, placements: [P('x', 'X', 0, 10), P('y', 'Y', 10, 10)], warnings: [], sourceDigest: 'n', origin: 'nested' };
    const root: EditRevision = { id: 'root', revision: 1, label: 'root', rate: rat(24), duration: 20, placements: [{ ...P('n', 'X', 0, 20), child: { kind: 'edit', id: 'n', revision: 1 } }], warnings: [], sourceDigest: 'r', origin: 'cutrecall-json' };
    const plan = planRepairs(camp([root, n], [R('X', 0, 3)], ['X', 'Y']));
    expect(plan.candidates.some((x) => x.id.startsWith('trim:n@1'))).toBe(false);
    const solo: EditRevision = { id: 's', revision: 1, label: 's', rate: rat(24), duration: 30, placements: [P('a', 'X', 0, 10)], warnings: [], sourceDigest: 's', origin: 'cutrecall-json' };
    const out = applyChanges(camp([solo], [], ['X']), [{ kind: 'trim', editKey: 's@1', occurrenceId: 'a', head: 3, tail: 0 }]);
    expect(out.edits.find((e) => e.id === 's' && e.revision === 2)!.duration).toBe(27);
  });

  it('8. a slip moves its transition handles with it', () => {
    const r = importOtio(tl([clip('A', 10, 10), { OTIO_SCHEMA: 'Transition.1', in_offset: rt(2), out_offset: rt(2) }, clip('B', 30, 10)]), { editId: 'e', confirmed: confirmed('A', 'B') });
    if (!r.ok) throw new Error('import');
    const out = applyChanges(camp([...r.edits], [], ['A', 'B']), [{ kind: 'slip', editKey: 'e@1', occurrenceId: 't0.i0', by: 5 }]);
    const e2 = out.edits.find((e) => e.id === 'e' && e.revision === 2)!;
    const main = e2.placements.find((p) => p.occurrenceId === 't0.i0')!;
    const tail = e2.placements.find((p) => p.occurrenceId === 't0.i0+tail')!;
    expect(main.mapping).toEqual({ kind: 'linear', s0: rat(15), r: rat(1) });
    expect(tail.mapping).toEqual({ kind: 'linear', s0: rat(25), r: rat(1) });
  });

  it('9-10. a reschedule never lands before the lift or inside another window', () => {
    const P: Placement = { occurrenceId: 'a', label: 'a', child: { kind: 'asset', id: 'X', revision: 1 }, parentSpan: { start: 0, end: 10 }, mapping: { kind: 'linear', s0: rat(0), r: rat(1) }, track: { index: 0, name: 'V1', kind: 'video' }, enabled: true, certainty: 'exact' };
    const e: EditRevision = { id: 'e', revision: 1, label: 'e', rate: rat(24), duration: 10, placements: [P], warnings: [], sourceDigest: 'e', origin: 'cutrecall-json' };
    const base = camp([e], [R('X', 0, 10, { before: '2026-06-01T12:00:00.500Z' })], ['X']);
    const c = { ...base, deliveries: base.deliveries.map((d) => ({ ...d, latestPublishAt: '2026-06-01T18:00:00Z' })) };
    const plan = planRepairs(c, { mode: 'allow-rescheduling', costs: { reschedule: 0.1 } });
    const ch = plan.chosen.find((x) => x.kind === 'reschedule')!.changes[0] as { publishAt: string };
    expect(parseInstant(ch.publishAt)).toBeGreaterThanOrEqual(parseInstant('2026-06-01T12:00:00.500Z'));
    expect(plan.after!.holds).toEqual([]);
    const two = { ...c, restrictions: [R('X', 0, 10, { id: 'r1', before: '2026-06-01T12:00:00Z' }), R('X', 0, 10, { id: 'r2', notBefore: '2026-06-01T12:00:00Z' })] };
    expect(planRepairs(two, { mode: 'allow-rescheduling' }).candidates.some((x) => x.kind === 'reschedule')).toBe(false);
  });

  it('11. invalid calendar values are rejected', () => {
    for (const bad of ['2026-02-30T00:00:00Z', '2026-13-01T00:00:00Z', '2026-01-01T24:00:00Z', '2026-01-01T10:00:60Z', '2026-01-01T10:00:00+25:00']) expect(() => parseInstant(bad), bad).toThrow();
    expect(parseInstant('2028-02-29T00:00:00Z')).toBe(Date.UTC(2028, 1, 29));
  });
});
