import { describe, expect, it } from 'vitest';
import { CampaignIndex, deliveryMargins, setRestrictionSpan, type Campaign } from '../src/index.ts';
import { racing } from './helpers.ts';

const margins = (c: Campaign, id: string) => {
  const ix = new CampaignIndex(c);
  return deliveryMargins(ix, c.deliveries.find((d) => d.id === id)!);
};

describe('safety margin', () => {
  it('the bumper has 0 frames of margin before anyone clicks +1 frame', () => {
    const [m] = margins(racing().campaign, 'bumper');
    expect(m!.overlapping).toBe(false);
    expect(m!.frames).toEqual({ value: 0, side: 'end', nextFrame: 252 });
    expect(m!.summary).toMatch(/^0 frames of margin: source frame 252/);
  });

  it('margin is exact: shrinking the restriction by n frames gives n frames of margin', () => {
    for (const n of [1, 5, 11]) {
      const c = setRestrictionSpan(racing().campaign, 'embargo-7', 240, 252 - n);
      expect(margins(c, 'bumper')[0]!.frames).toEqual({ value: n, side: 'end', nextFrame: 252 });
    }
  });

  it('growing the restriction by margin + 1 frames always turns the delivery into an overlap', () => {
    const base = setRestrictionSpan(racing().campaign, 'embargo-7', 240, 247);
    const m = margins(base, 'bumper')[0]!.frames!;
    expect(margins(setRestrictionSpan(base, 'embargo-7', 240, 247 + m.value), 'bumper')[0]!.overlapping).toBe(false);
    expect(margins(setRestrictionSpan(base, 'embargo-7', 240, 247 + m.value + 1), 'bumper')[0]!.overlapping).toBe(true);
  });

  it('reports time margin for a cut outside the window, and overlap for held cuts', () => {
    const bts = margins(racing().campaign, 'bts')[0]!;
    expect(bts.overlapping).toBe(true);
    expect(bts.applies).toBe(false);
    expect(bts.minutes).toEqual({ value: 15, relation: 'after-lift' });
    const launch = margins(racing().campaign, 'launch')[0]!;
    expect(launch.overlapping).toBe(true);
    expect(launch.applies).toBe(true);
    expect(launch.minutes).toBeNull();
  });

  it('a margin on the start side is found when the cut only uses earlier frames', () => {
    const c = setRestrictionSpan(racing().campaign, 'embargo-7', 300, 320);
    const all = c.deliveries.map((d) => [d.id, margins(c, d.id)[0]?.frames] as const);
    expect(all.some(([, f]) => f?.side === 'start')).toBe(true);
    for (const [id, f] of all) {
      if (!f) continue;
      const grown = f.side === 'start' ? setRestrictionSpan(c, 'embargo-7', 300 - f.value - 1, 320) : setRestrictionSpan(c, 'embargo-7', 300, 320 + f.value + 1);
      expect(margins(grown, id)[0]!.overlapping, id).toBe(true);
    }
  });
});
