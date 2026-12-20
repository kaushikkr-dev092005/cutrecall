import { describe, expect, it } from 'vitest';
import { analyzeCampaign, applyDraft, draftRestriction, loadSample, type Campaign } from '../src/index.ts';
import { bundle, racing } from './helpers.ts';

const NOW = '2026-12-18T09:00:00Z';
const draft = (text: string, c: Campaign = racing().campaign) => draftRestriction(c, { text, issueKey: 'KAN-4', commentId: '10010', author: 'Legal' }, { now: NOW });

describe('embargo intake', () => {
  it('reads source, inclusive frames, a clock time and a zone abbreviation', () => {
    const d = draft('Please hold Cam 07 frames 240-252 until 6 pm IST');
    expect(d.questions).toEqual([]);
    expect(d.asset).toMatchObject({ id: 'cam07', matched: 'Cam 07' });
    expect(d.span).toEqual({ start: 240, end: 253 });
    expect(d.before).toBe('2026-12-20T18:00:00+05:30');
    expect(d.replaces).toEqual({ id: 'embargo-7', revision: 1 });
    expect(d.restriction).toMatchObject({ id: 'embargo-7', revision: 2, span: { start: 240, end: 253 }, before: '2026-12-20T18:00:00+05:30', evidence: { kind: 'document', ref: 'KAN-4#comment-10010' } });
    expect(d.assumptions.join(' ')).toMatch(/end inclusive/);
    expect(d.assumptions.join(' ')).toMatch(/No date given; used the day of the current restriction time \(2026-12-20\)/);
  });

  it('"through <timecode>" keeps the current start and reads SS:FF at the source rate', () => {
    const d = draft('hold Cam 07 through 10:12 until 6 pm IST');
    expect(d.span).toEqual({ start: 240, end: 253 });
    expect(d.assumptions.join(' ')).toMatch(/new last restricted frame \(252\)/);
  });

  it('a clock time is never read as a timecode, and a timecode range is read as frames', () => {
    const d = draft('Camera 07 00:00:10:00 to 00:00:10:11 embargoed until 18:00 IST on 20 Dec 2026');
    expect(d.span).toEqual({ start: 240, end: 252 });
    expect(d.before).toBe('2026-12-20T18:00:00+05:30');
  });

  it('applying the confirmed draft reproduces the +1 frame hold on the bumper', () => {
    const c = applyDraft(racing().campaign, draft('hold Cam 07 frames 240 to 252 until 6 pm IST'), 'Priya Nair');
    const bumper = analyzeCampaign(c).deliveries.find((x) => x.delivery.id === 'bumper')!;
    expect(bumper.status).toBe('hold');
    expect(bumper.affectedSpans).toEqual([{ start: 24, end: 25 }]);
    expect(c.restrictions[0]).toMatchObject({ revision: 2, confirmedBy: 'Priya Nair' });
  });

  it('consent withdrawn from a time becomes notBefore with no lift', () => {
    const doc = loadSample(bundle('documentary')).campaign;
    const d = draftRestriction(doc, { text: 'Consent withdrawn for Cam A frames 300-323 from 9am UK time 21 Dec 2026' }, { now: NOW });
    expect(d.questions).toEqual([]);
    expect(d.asset!.id).toBe('ferry_a');
    expect(d.notBefore).toBe('2026-12-21T09:00:00+00:00');
    expect(d.restriction!.before).toBeUndefined();
  });

  it('"no lift" means every publication', () => {
    const d = draft('Cam 07 frames 240-251: no lift, never publish');
    expect(d.questions).toEqual([]);
    expect(d.restriction!.before).toBeUndefined();
    expect(d.restriction!.notBefore).toBeUndefined();
  });

  it('turns anything it cannot read into questions and refuses to apply', () => {
    const a = draft('please hold the livery shot until later');
    expect(a.restriction).toBeNull();
    expect(a.questions.join(' ')).toMatch(/Which source is restricted/);
    const b = draft('hold Cam 07 frames 240-400 until 6pm IST');
    expect(b.questions.join(' ')).toMatch(/outside the source, which has frames 0–335/);
    const c = draft('hold Cam 07 frames 240-251');
    expect(c.assumptions.join(' ')).toMatch(/kept the current restriction times/);
    expect(() => applyDraft(racing().campaign, a, 'x')).toThrow(/open questions/);
  });

  it('flags a wall-clock time that does not exist or happens twice', () => {
    const doc = loadSample(bundle('documentary')).campaign;
    const gap = draftRestriction(doc, { text: 'Cam A frames 300-323 until 01:30 Europe/London on 29 Mar 2026' }, { now: NOW });
    expect(gap.questions.join(' ')).toMatch(/does not exist/);
    const twice = draftRestriction(doc, { text: 'Cam A frames 300-323 until 01:30 Europe/London on 25 Oct 2026' }, { now: NOW });
    expect(twice.questions.join(' ')).toMatch(/happens twice/);
  });

  it('refuses a stale draft and validates edits made on the review screen', () => {
    const d = draft('hold Cam 07 frames 240-252 until 6 pm IST');
    const once = applyDraft(racing().campaign, d, 'P');
    expect(() => applyDraft(once, d, 'P')).toThrow(/changed after this draft/);
    expect(() => applyDraft(racing().campaign, d, 'P', { span: { start: 300, end: 400 } })).toThrow(/within 0–335/);
    expect(applyDraft(racing().campaign, d, 'P', { span: { start: 240, end: 254 } }).restrictions[0]!.span).toEqual({ start: 240, end: 254 });
  });
});
