/**
 * Deeper randomized comparison with the independent per-frame oracle in tests/oracle/enumerate.ts:
 * three nesting levels, an edit shared by two parents, several sources and restrictions, audio
 * tracks, disabled items, fractional source origins, unknown time mappings, and one index reused
 * for every trace (which is how an analysis runs, and what the shared trace memo relies on).
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { exposedFrames } from '../../../tests/oracle/enumerate.ts';
import { CampaignIndex, DEFAULT_COSTS, analyzeCampaign, rat, resolveFrame, traceEdit, type Campaign, type EditRevision, type Mapping, type Placement, type Restriction } from '../src/index.ts';

const ASSETS = ['camA', 'camB', 'camC'] as const;

const mappingArb: fc.Arbitrary<Mapping> = fc.oneof(
  { weight: 6, arbitrary: fc.record({ kind: fc.constant('linear' as const), s0: fc.tuple(fc.integer({ min: 0, max: 180 }), fc.constantFrom(1, 2, 3)).map(([n, d]) => rat(n, d)), r: fc.constantFrom(rat(1), rat(1, 2), rat(1, 3), rat(2), rat(3), rat(3, 2), rat(5, 4), rat(25, 24), rat(1001, 1000), rat(1250, 1001)) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('reverse' as const), end: fc.integer({ min: 30, max: 90 }) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('freeze' as const), frame: fc.integer({ min: 0, max: 90 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('unknown' as const), reason: fc.constant('speed ramp') }) },
);

const rawPlacement: fc.Arbitrary<Raw> = fc.record({
  start: fc.integer({ min: 0, max: 50 }),
  len: fc.integer({ min: 1, max: 30 }),
  mapping: mappingArb,
  track: fc.integer({ min: 0, max: 3 }),
  enabled: fc.integer({ min: 0, max: 9 }).map((n) => n > 0),
  target: fc.integer({ min: 0, max: 9 }),
});
interface Raw { start: number; len: number; mapping: Mapping; track: number; enabled: boolean; target: number }
interface RawCampaign { leaf: Raw[]; shared: Raw[]; mid: Raw[]; top: Raw[]; restrictions: { asset: number; start: number; len: number }[] }

function build(id: string, raws: readonly Raw[], nestable: readonly string[]): EditRevision {
  const placements: Placement[] = raws.map((p, i) => {
    // Track 3 is an audio track: a picture restriction must never be traced through it.
    const audio = p.track === 3;
    const nested = nestable.length > 0 && p.target < 5;
    return {
      occurrenceId: `${id}.${i}`,
      label: `${id}.${i}`,
      child: nested ? { kind: 'edit', id: nestable[p.target % nestable.length]!, revision: 1 } : { kind: 'asset', id: ASSETS[p.target % ASSETS.length]!, revision: 1 },
      parentSpan: { start: p.start, end: p.start + p.len },
      mapping: p.mapping,
      track: { index: p.track, name: audio ? 'A1' : `V${p.track + 1}`, kind: audio ? 'audio' : 'video' },
      enabled: p.enabled,
      certainty: 'exact',
    };
  });
  return { id, revision: 1, label: id, rate: rat(24), duration: Math.max(...placements.map((p) => p.parentSpan.end)), placements, warnings: [], sourceDigest: id, origin: 'cutrecall-json' };
}

const frames = (spans: readonly { span: { start: number; end: number } }[]): number[] => {
  const out = new Set<number>();
  for (const h of spans) for (let f = h.span.start; f < h.span.end; f++) out.add(f);
  return [...out].sort((a, b) => a - b);
};
const sorted = (s: Set<number>) => [...s].sort((a, b) => a - b);

const campaignArb: fc.Arbitrary<RawCampaign> = fc.record({
  leaf: fc.array(rawPlacement, { minLength: 1, maxLength: 5 }),
  shared: fc.array(rawPlacement, { minLength: 1, maxLength: 4 }),
  mid: fc.array(rawPlacement, { minLength: 1, maxLength: 5 }),
  top: fc.array(rawPlacement, { minLength: 1, maxLength: 6 }),
  restrictions: fc.array(fc.record({ asset: fc.integer({ min: 0, max: 2 }), start: fc.integer({ min: 0, max: 150 }), len: fc.integer({ min: 1, max: 40 }) }), { minLength: 1, maxLength: 3 }),
});

function campaignOf(x: RawCampaign): Campaign {
  const edits = [build('leaf', x.leaf, []), build('shared', x.shared, []), build('mid', x.mid, ['leaf', 'shared']), build('top', x.top, ['mid', 'shared', 'leaf'])];
  const restrictions: Restriction[] = x.restrictions.map((r, i) => ({ id: `r${i}`, revision: 1, label: `r${i}`, asset: { id: ASSETS[r.asset]!, revision: 1 }, span: { start: r.start, end: r.start + r.len }, reason: '', authority: '' }));
  return {
    schema: 'cutrecall.campaign/1', id: 'deep', label: 'deep', synthetic: true, zone: 'UTC',
    assets: ASSETS.map((id) => ({ kind: 'asset' as const, id, revision: 1, label: id, rate: rat(24), available: { start: 0, end: 2000 }, identity: 'declared' as const })),
    edits,
    deliveries: ['top', 'mid', 'shared'].map((id) => ({ id, label: id, edit: { id, revision: 1 }, publishAt: '2026-01-01T00:00:00Z', zone: 'UTC', region: 'GB', outlet: 'web' })),
    restrictions, alternates: [], manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS,
  };
}

describe('exposure engine vs the independent oracle on three-level compositions', () => {
  it('finds exactly the oracle frame set for every edit and restriction, with one shared index', () => {
    fc.assert(
      fc.property(campaignArb, (x) => {
        const c = campaignOf(x);
        const ix = new CampaignIndex(c);
        for (const r of c.restrictions)
          for (const k of ['top@1', 'mid@1', 'shared@1', 'leaf@1']) {
            expect(frames(traceEdit(ix, r, k)), `${r.id} in ${k}`).toEqual(sorted(exposedFrames(c, r, k)));
          }
      }),
      { numRuns: 600, seed: 20261221 },
    );
  });

  it('gives the same answer from a reused index as from a fresh one, in any trace order', () => {
    fc.assert(
      fc.property(campaignArb, fc.shuffledSubarray(['top@1', 'mid@1', 'shared@1', 'leaf@1'], { minLength: 4 }), (x, order) => {
        const c = campaignOf(x);
        const reused = new CampaignIndex(c);
        for (const k of order)
          for (const r of c.restrictions) {
            const again = traceEdit(reused, r, k);
            expect(again).toEqual(traceEdit(new CampaignIndex(c), r, k));
            expect(traceEdit(reused, r, k)).toBe(again); // a finished trace is returned as is
          }
      }),
      { numRuns: 200, seed: 77 },
    );
  });

  it('never leaves a visibly restricted frame out of a delivery finding', () => {
    fc.assert(
      fc.property(campaignArb, (x) => {
        const c = campaignOf(x);
        const a = analyzeCampaign(c);
        for (const d of a.deliveries) {
          const flagged = new Set<number>();
          for (const f of [...d.violations, ...d.outsidePolicy]) for (const s of f.outputSpans) for (let i = s.start; i < s.end; i++) flagged.add(i);
          const edit = a.index.edit(d.editKey)!;
          for (let f = 0; f < edit.duration; f++) {
            // What the top-most enabled video layer actually shows at this output frame.
            const t = resolveFrame(a.index, d.editKey, f);
            if (t.kind !== 'asset') continue;
            const restricted = c.restrictions.some((r) => `${r.asset.id}@${r.asset.revision}` === t.asset && t.frame >= r.span.start && t.frame < r.span.end);
            if (restricted) expect(flagged.has(f), `${d.delivery.id} output ${f} shows ${t.asset}#${t.frame}`).toBe(true);
          }
          // No restriction window is configured, so anything flagged is a hold or a review, never clear.
          if (flagged.size) expect(['hold', 'review-required']).toContain(d.status);
        }
      }),
      { numRuns: 300, seed: 4242 },
    );
  });
});
