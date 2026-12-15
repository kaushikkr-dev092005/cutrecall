import { describe, expect, it } from 'vitest';
import { alignSequences, hamming, informative } from '../src/index.ts';
import { bundle } from './helpers.ts';

describe('perceptual alignment', () => {
  const B = bundle('documentary');
  const rep = (f: string) => B.mediaReports.find((r) => r.fileName === f)!;
  const query = rep('ferry_a.mp4').dhash!.slice(300, 324);

  it('hamming distance and flat-frame filter', () => {
    expect(hamming('0000000000000000', 'ffffffffffffffff')).toBe(64);
    expect(hamming('00000000000000f0', '0000000000000000')).toBe(4);
    expect(informative('0000000000000000')).toBe(false);
  });

  it('finds forward, reversed and frozen uses and nothing in the clean re-cut', () => {
    const fwd = alignSequences(query, rep('trailer-v1.mp4').dhash!);
    expect(fwd.runs.filter((r) => r.confidence === 'aligned').map((r) => [r.target.start, r.target.end, r.direction])).toEqual([[8, 32, 'forward']]);
    const rev = alignSequences(query, rep('short-v1.mp4').dhash!);
    expect(rev.runs.find((r) => r.direction === 'reverse')!.target).toEqual({ start: 8, end: 20 });
    const hold = alignSequences(query, rep('sponsor-v1.mp4').dhash!);
    expect(hold.runs.find((r) => r.direction === 'hold')!.target).toEqual({ start: 10, end: 34 });
    expect(alignSequences(query, rep('doc-v2.mp4').dhash!).runs.filter((r) => r.confidence === 'aligned')).toEqual([]);
  });
});