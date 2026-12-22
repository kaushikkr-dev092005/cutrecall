import { describe, expect, it } from 'vitest';
import { analyzeCampaign, setAsOf } from '../src/index.ts';
import { camp, restriction } from './synthetic.ts';

const one = (c: ReturnType<typeof camp>, opts = {}) => analyzeCampaign(c, opts).deliveries[0]!;

// Delivery publishes 10:00Z; the restriction on source frames 10-19 lifts at 12:00Z.
describe('as-of clock statuses', () => {
  it('before publication the cut is a hold and not published', () => {
    const d = one(setAsOf(camp(), '2026-06-01T09:00:00Z'));
    expect(d.status).toBe('hold');
    expect(d.published).toBe(false);
    expect(d.evaluatedAt).toBe('2026-06-01T10:00:00Z');
    expect(d.affectedSpans).toEqual([{ start: 10, end: 20 }]);
  });

  it('live inside the embargo is takedown-required, evaluated at the as-of instant', () => {
    const d = one(setAsOf(camp(), '2026-06-01T11:00:00Z'));
    expect(d.status).toBe('takedown-required');
    expect(d.label).toBe('Published: takedown required');
    expect(d.published).toBe(true);
    expect(d.evaluatedAt).toBe('2026-06-01T11:00:00Z');
    expect(d.headline).toBe('Live since 2026-06-01 10:00 +00:00: 10 restricted frames at output 10–19');
    expect(d.nextAction).toMatch(/Take down or replace the published file on web/);
    expect(d.reasons.join(' ')).toMatch(/The published file shows src@1 frames 10–19/);
  });

  it('exactly at the publish time the delivery counts as published', () => {
    expect(one(setAsOf(camp(), '2026-06-01T10:00:00Z')).status).toBe('takedown-required');
  });

  it('exactly at the lift the restriction no longer applies: published, breach recorded', () => {
    const d = one(setAsOf(camp(), '2026-06-01T12:00:00Z'));
    expect(d.status).toBe('published');
    expect(d.headline).toBe('Published inside a restriction window that has since ended');
    expect(d.reasons.join(' ')).toMatch(/At release \(2026-06-01T10:00:00Z\) output 10–19 was restricted/);
    expect(d.reasons.join(' ')).toMatch(/Record the breach; no takedown is needed now/);
  });

  it('published with no restriction ever applying says so', () => {
    const c = camp({ restrictions: [restriction({ span: { start: 500, end: 510 } })] });
    const d = one(setAsOf(c, '2026-06-02T00:00:00Z'));
    expect(d.status).toBe('published');
    expect(d.headline).toBe('Published; no restriction applies to it now');
    expect(d.reasons).toEqual([]);
  });

  it('a published file needs no verified render or approval', () => {
    const d = one(setAsOf(camp({ restrictions: [] }), '2026-06-02T00:00:00Z'));
    expect(d.verification.ok).toBe(false);
    expect(d.status).toBe('published');
  });

  it('analyze options override the campaign clock and absence means planning mode', () => {
    const c = setAsOf(camp(), '2026-06-01T09:00:00Z');
    expect(one(c, { asOf: '2026-06-01T11:00:00Z' }).status).toBe('takedown-required');
    expect(one(setAsOf(camp(), null)).published).toBe(false);
    expect(one(camp()).status).toBe('hold');
  });

  it('a restriction that starts after release (consent withdrawn) makes a live file a takedown', () => {
    const r = restriction({ before: undefined, notBefore: '2026-06-01T11:00:00Z' });
    expect(one(setAsOf(camp({ restrictions: [r] }), '2026-06-01T10:30:00Z')).status).toBe('published');
    expect(one(setAsOf(camp({ restrictions: [r] }), '2026-06-01T11:30:00Z')).status).toBe('takedown-required');
  });

  it('counts and canShip reflect the statuses', () => {
    const a = analyzeCampaign(setAsOf(camp(), '2026-06-01T11:00:00Z'));
    expect(a.counts['takedown-required']).toBe(1);
    expect(a.counts.published).toBe(0);
    expect(a.canShip).toEqual([]);
  });
});
