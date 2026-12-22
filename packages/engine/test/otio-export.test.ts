import { describe, expect, it } from 'vitest';
import {
  CampaignIndex,
  analyzeCampaign,
  editKey,
  exportOtio,
  importOtio,
  loadSample,
  planRepairs,
  resolveFrame,
  setRestrictionSpan,
  traceEdit,
  type Campaign,
} from '../src/index.ts';
import { exposedFrames } from '../../../tests/oracle/enumerate.ts';
import { bundle, racing } from './helpers.ts';

/** What every output frame shows, followed to the camera frame. */
function frames(c: Campaign, k: string): string[] {
  const ix = new CampaignIndex(c);
  const e = ix.edit(k)!;
  const out: string[] = [];
  for (let f = 0; f < e.duration; f++) {
    const t = resolveFrame(ix, k, f);
    out.push(t.kind === 'asset' ? `${t.asset}#${t.frame}` : t.kind);
  }
  return out;
}

/** Re-import an exported edit into a copy of the campaign under a new revision number. */
function roundTrip(c: Campaign, k: string): { c2: Campaign; k2: string; warnings: readonly string[] } {
  const ex = exportOtio(c, k);
  const res = importOtio(ex.text, { revision: 900 });
  if (!res.ok) throw new Error(res.errors.map((e) => `${e.path}: ${e.message}`).join('; '));
  return { c2: { ...c, edits: [...c.edits, ...res.edits] }, k2: editKey(res.root), warnings: ex.warnings };
}

const deliveryEdits = (c: Campaign) => [...new Set(c.deliveries.map((d) => editKey(d.edit)))];

describe('OTIO export round trip', () => {
  for (const name of ['racing', 'documentary'] as const) {
    it(`${name}: every delivery timeline re-imports frame for frame`, () => {
      const c = loadSample(bundle(name)).campaign;
      for (const k of deliveryEdits(c)) {
        const { c2, k2, warnings } = roundTrip(c, k);
        // The only acceptable warning is for references that are unresolved in the source campaign too.
        expect(warnings.filter((w) => !/is not resolved in this campaign/.test(w)), k).toEqual([]);
        expect(frames(c2, k2), k).toEqual(frames(c, k));
      }
    });

    it(`${name}: exposure (with occlusion, transitions and nesting) is unchanged by the round trip`, () => {
      const c = loadSample(bundle(name)).campaign;
      const r = c.restrictions[0]!;
      for (const k of deliveryEdits(c)) {
        const { c2, k2 } = roundTrip(c, k);
        const spans = (cc: Campaign, kk: string) => traceEdit(new CampaignIndex(cc), r, kk).map((h) => [h.span.start, h.span.end, h.certainty]).sort();
        expect(spans(c2, k2), k).toEqual(spans(c, k));
        expect([...exposedFrames(c2, r, k2)].sort(), k).toEqual([...exposedFrames(c, r, k)].sort());
      }
    });
  }

  it('the documentary sample keeps its reverse, freeze, half-speed and dissolve through the round trip', () => {
    const c = loadSample(bundle('documentary')).campaign;
    const texts = deliveryEdits(c).map((k) => exportOtio(c, k).text).join('\n');
    expect(texts).toContain('"time_scalar": -1');
    expect(texts).toContain('FreezeFrame.1');
    expect(texts).toContain('"time_scalar": 0.5');
    expect(texts).toContain('Transition.1');
  });

  it('the repaired bumper exports as a file that re-imports clean', () => {
    const c = setRestrictionSpan(racing().campaign, 'embargo-7', 240, 253);
    const plan = planRepairs(c);
    const after = plan.after!.campaign;
    const bumper = after.deliveries.find((d) => d.id === 'bumper')!;
    const k = editKey(bumper.edit);
    expect(k).not.toBe('bumper@1');
    const { c2, k2 } = roundTrip(after, k);
    const ix = new CampaignIndex(c2);
    expect(traceEdit(ix, c2.restrictions[0]!, k2)).toEqual([]);
    expect(frames(c2, k2)).toEqual(frames(after, k));
    const parsed = JSON.parse(exportOtio(after, k).text);
    expect(parsed.metadata.cutrecall.derivedFrom).toMatchObject({ id: 'bumper', revision: 1 });
    // And the analysis of the original file still holds the bumper.
    expect(analyzeCampaign(c).deliveries.find((d) => d.delivery.id === 'bumper')!.status).toBe('hold');
  });

  it('flags what OTIO cannot carry instead of exporting it silently', () => {
    const c = racing().campaign;
    const e = c.edits.find((x) => x.id === 'bumper' && x.revision === 1)!;
    const p0 = e.placements[0]!;
    const odd = { ...e, revision: 7, placements: [{ ...p0, mapping: { kind: 'unknown' as const, reason: 'speed ramp' } }, ...e.placements.slice(1)] };
    const c2 = { ...c, edits: [...c.edits, odd] };
    const ex = exportOtio(c2, 'bumper@7');
    expect(ex.warnings.join(' ')).toMatch(/unsupported time mapping \(speed ramp\)/);
    const back = importOtio(ex.text, { revision: 901 });
    expect(back.ok && back.root.placements[0]!.mapping.kind).toBe('unknown');
  });
});
