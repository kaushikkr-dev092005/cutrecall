import { describe, expect, it } from 'vitest';
import { applyDraft, draftRestriction, type Campaign } from '../src/index.ts';
import { racing } from './helpers.ts';

const NOW = '2026-12-18T09:00:00Z';
const draft = (text: string, c: Campaign = racing().campaign) => draftRestriction(c, { text, issueKey: 'KAN-4', commentId: '10010', author: 'Legal' }, { now: NOW });

const RELEASES = [
  'cam07 frames 240-260 are cleared for release',
  'please do NOT restrict cam07 frames 240-260',
  "Don't restrict Cam 07 frames 240-260",
  'Cam 07 frames 240-260 approved for release',
  'Cam 07 frames 240-260 are no longer restricted',
  'lift the hold on Cam 07 frames 240-260',
  'Please remove the restriction on Cam 07 frames 240-260',
  'Cam 07 frames 240-260 should not be embargoed',
  'Cam 07 is ok to publish, frames 240-260',
  'the embargo on Cam 07 frames 240-260 has been lifted',
  'Cam 07 frames 240-260 unrestricted',
  'no restriction on Cam 07 frames 240-260',
];

describe('intake reads release and clearance wording as a release', () => {
  for (const text of RELEASES) {
    it(`"${text}" is not an auto-confirmable restriction`, () => {
      const d = draft(text);
      expect(d.restriction).toBeNull();
      expect(d.questions.length).toBeGreaterThan(0);
      expect(d.questions.join(' ')).toMatch(/reads as a release/i);
      expect(d.questions.join(' ')).toMatch(/confirm/i);
      expect(() => applyDraft(racing().campaign, d, 'P')).toThrow(/open questions/);
    });
  }

  it('does not extend the existing restriction to 240-260', () => {
    const d = draft('cam07 frames 240-260 are cleared for release');
    expect(d.restriction?.span).toBeUndefined();
  });
});

describe('intake asks when no change can be read', () => {
  for (const text of ['cam07 looks great, nice work everyone', 'cam07', 'Cam 07 is in the grade now']) {
    it(`"${text}" gets a blocking no-change question`, () => {
      const d = draft(text);
      expect(d.restriction).toBeNull();
      expect(d.questions.join(' ')).toMatch(/no change/i);
    });
  }
});

describe('intake keeps restricting wording working', () => {
  it('the documented positive case has no blocking question', () => {
    const d = draft('hold Cam 07 frames 240-252 until 6 pm IST');
    expect(d.questions).toEqual([]);
    expect(d.span).toEqual({ start: 240, end: 253 });
    expect(d.before).toBe('2026-12-20T18:00:00+05:30');
    expect(d.restriction).not.toBeNull();
  });

  it.each([
    'Cam 07 frames 240-251: no lift, never publish',
    'Restrict Cam 07 frames 240-252 until 6 pm IST',
    'Do not use Cam 07 frames 240-252 until 6 pm IST',
    'Cam 07 frames 240-252 embargoed until 6 pm IST',
    'hold Cam 07 frames 240-251',
  ])('"%s" still drafts', (text) => {
    const d = draft(text);
    expect(d.questions).toEqual([]);
    expect(d.restriction).not.toBeNull();
  });
});
