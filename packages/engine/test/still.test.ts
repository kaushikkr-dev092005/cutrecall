import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { alignSequences, dhashPixels, matchStill, proposeFromStill } from '../src/index.ts';
import { racing, root } from './helpers.ts';

/** Minimal binary PPM (P6) reader for test fixtures. */
function ppm(name: string): { w: number; h: number; data: Uint8Array } {
  const b = readFileSync(resolve(root, 'fixtures', 'stills', `${name}.ppm`));
  let pos = 0;
  const token = (): string => {
    while (b[pos] === 0x20 || b[pos] === 0x0a || b[pos] === 0x0d || b[pos] === 0x09) pos++;
    let s = '';
    while (pos < b.length && ![0x20, 0x0a, 0x0d, 0x09].includes(b[pos]!)) s += String.fromCharCode(b[pos++]!);
    return s;
  };
  if (token() !== 'P6') throw new Error('not a binary PPM');
  const w = Number(token()), h = Number(token());
  token();
  pos++;
  return { w, h, data: b.subarray(pos, pos + w * h * 3) };
}
const hashOf = (name: string) => {
  const p = ppm(name);
  return dhashPixels(p.data, p.w, p.h, 3);
};

describe('recall from a still', () => {
  it('a lossy, rescaled screenshot of cam07 frame 245 matches cam07 inside the restricted shot', () => {
    const s = matchStill(racing().campaign, hashOf('cam07-245'));
    expect(s.informative).toBe(true);
    const best = s.matches[0]!;
    expect(best.via).toBe('source');
    expect(best.source!.asset).toBe('cam07@1');
    expect(best.source!.frame).toBeGreaterThanOrEqual(240);
    expect(best.source!.frame).toBeLessThan(252);
  });

  it('proposes the run of source frames that look like the still, around the match', () => {
    const c = racing().campaign;
    const h = hashOf('cam07-245');
    const p = proposeFromStill(c, h, matchStill(c, h).matches[0]!.source!);
    expect(p.asset).toEqual({ id: 'cam07', revision: 1 });
    expect(p.span.start).toBe(240);
    expect(p.span.end).toBeGreaterThanOrEqual(246);
    expect(p.span.end).toBeLessThanOrEqual(252);
  });

  it('a frame grabbed from a delivered render is traced back to the camera frame it shows', () => {
    const s = matchStill(racing().campaign, hashOf('bumper-24'));
    const viaBumper = s.matches.find((m) => m.via === 'render' && m.fileName === 'bumper-v1.mp4');
    expect(viaBumper).toMatchObject({ frame: 24, source: { asset: 'cam07@1', frame: 252 }, output: { editKey: 'bumper@1', frame: 24 } });
    expect(s.matches[0]!.source).toEqual({ asset: 'cam07@1', frame: 252 });
  });

  it('a 9:16 vertical crop matches through the stored crop regions', () => {
    const s = matchStill(racing().campaign, hashOf('launch-210-vertical'));
    const best = s.matches[0]!;
    expect(best.region).toMatch(/^vertical 9:16/);
    expect(best.source!.asset).toBe('cam07@1');
    expect(best.source!.frame).toBeGreaterThanOrEqual(240);
    expect(best.source!.frame).toBeLessThan(252);
  });

  it('the clean alternate take matches alt02, not the restricted camera', () => {
    const s = matchStill(racing().campaign, hashOf('alt02-245'));
    expect(s.matches[0]!.source!.asset).toBe('alt02@1');
  });

  it('a flat still is refused rather than matched', () => {
    const black = new Uint8Array(64 * 36 * 4).fill(0);
    const s = matchStill(racing().campaign, dhashPixels(black, 64, 36));
    expect(s.informative).toBe(false);
    expect(s.matches).toEqual([]);
  });

  it('dhashPixels is invariant to brightness offset and gain', () => {
    const p = ppm('cam07-245');
    const shifted = p.data.map((v) => Math.min(255, Math.round(v * 0.8 + 20)));
    expect(dhashPixels(shifted, p.w, p.h, 3)).toBe(dhashPixels(p.data, p.w, p.h, 3));
    expect(() => dhashPixels(p.data, p.w, p.h, 3, { x: 0, y: 0, w: 4, h: 4 })).toThrow(RangeError);
  });

  it('render search accepts per-frame region hashes, and a region needs a closer match than the whole frame', () => {
    const q = [['0f0f0f0f0f0f0f0f', 'ffff0000ffff0000']];
    // Distance 6 to the region hash: inside maxDistance 8, outside the region limit 5.
    const near = 'ffff0000ffff003f';
    expect(alignSequences(q, [near], { maxDistance: 8, minRun: 1 }).runs).toEqual([]);
    expect(alignSequences(q, [near], { maxDistance: 8, regionMaxDistance: 6, minRun: 1 }).runs).toHaveLength(1);
  });
});
