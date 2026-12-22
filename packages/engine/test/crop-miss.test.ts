/**
 * The known limit of perceptual search: a 9:16 crop taken 20% in from the left edge falls between
 * the stored crop windows and is missed completely, while a centred 9:16 crop is found. The frames
 * come from the recorded FFmpeg evaluation (tools/eval-fingerprint.mts writes
 * docs/measurements/fingerprint.json); these tests keep that miss on the record, so regenerated
 * measurements cannot drop or change it unnoticed, and keep a miss from ever reading as clearance.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { matchStill } from '../src/index.ts';
import { racing, root } from './helpers.ts';

interface Row { mode: string; maxDistance: number; case: string; truthFrames: number; truePositives: number; falsePositives: number; falseNegatives: number }
const rows = (JSON.parse(readFileSync(resolve(root, 'docs', 'measurements', 'fingerprint.json'), 'utf8')) as { results: Row[] }).results;
const row = (mode: string, maxDistance: number, name: string): Row => {
  const r = rows.find((x) => x.mode === mode && x.maxDistance === maxDistance && x.case === name);
  if (!r) throw new Error(`fingerprint.json has no row for "${name}" (${mode}, ≤${maxDistance})`);
  return r;
};

describe('recorded crop evaluation', () => {
  const REGIONS = 'whole frame + crop regions';
  const OFF_CENTRE = 'trailer, 9:16 vertical crop (off centre, 20%)';
  const CENTRE = 'trailer, 9:16 vertical crop (centre)';

  it('the off-centre vertical crop is a complete miss at every recorded threshold, with and without crop regions', () => {
    for (const mode of ['whole frame', REGIONS])
      for (const d of [4, 8, 12]) {
        const r = row(mode, d, OFF_CENTRE);
        expect(r.truthFrames).toBe(24);
        expect([mode, d, r.truePositives, r.falseNegatives]).toEqual([mode, d, 0, 24]);
      }
  });

  it('the centred vertical crop is found in full with crop regions at the shipped threshold, and missed without them', () => {
    expect(row(REGIONS, 8, CENTRE)).toMatchObject({ truePositives: 24, falsePositives: 0, falseNegatives: 0 });
    expect(row('whole frame', 8, CENTRE)).toMatchObject({ truePositives: 0, falseNegatives: 24 });
  });

  it('clean controls stay clean at the shipped threshold', () => {
    const controls = rows.filter((x) => x.mode === REGIONS && x.maxDistance === 8 && x.truthFrames === 0);
    expect(controls.length).toBeGreaterThan(0);
    for (const c of controls) expect([c.case, c.falsePositives]).toEqual([c.case, 0]);
  });
});

describe('a miss is never clearance', () => {
  it('a still that matches nothing says so and says that this proves nothing', () => {
    // An informative hash that is far from every frame of the sample media.
    const s = matchStill(racing().campaign, 'a5a5a5a55a5a5a5a', { maxDistance: 2, regionMaxDistance: 2 });
    expect(s.informative).toBe(true);
    expect(s.matches).toEqual([]);
    expect(s.note).toMatch(/does not prove absence/);
  });
});
