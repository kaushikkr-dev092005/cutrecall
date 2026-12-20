import { describe, expect, it } from 'vitest';
import { analyzeCampaign, planRepairs, setAsOf, type Campaign } from '../src/index.ts';
import { racing } from './helpers.ts';

const status = (c: Campaign) => Object.fromEntries(analyzeCampaign(c).deliveries.map((d) => [d.delivery.id, d.status]));

describe('already-published recall (as-of clock)', () => {
  it('planning mode (no as-of) never treats a delivery as published', () => {
    const a = analyzeCampaign(racing().campaign);
    expect(a.deliveries.every((d) => !d.published)).toBe(true);
    expect(a.deliveries.find((d) => d.delivery.id === 'launch')!.evaluatedAt).toBe('2026-12-20T17:30:00+05:30');
  });

  it('inside the embargo, live cuts need takedown and unreleased cuts are still on hold', () => {
    const c = setAsOf(racing().campaign, '2026-12-20T17:50:00+05:30');
    const s = status(c);
    expect(s['launch']).toBe('takedown-required');
    expect(s['short']).toBe('takedown-required');
    expect(s['bumper']).not.toBe('takedown-required');
    const launch = analyzeCampaign(c).deliveries.find((d) => d.delivery.id === 'launch')!;
    expect(launch.published).toBe(true);
    expect(launch.affectedSpans).toEqual([{ start: 204, end: 216 }]);
    expect(launch.headline).toBe('Live since 2026-12-20 17:30 +05:30: 12 restricted frames at output 204–215');
    expect(launch.nextAction).toMatch(/Take down or replace/);
  });

  it('after the lift, an early release is recorded as a past breach and needs no takedown', () => {
    const launch = analyzeCampaign(setAsOf(racing().campaign, '2026-12-20T18:10:00+05:30')).deliveries.find((d) => d.delivery.id === 'launch')!;
    expect(launch.status).toBe('published');
    expect(launch.headline).toMatch(/restriction window that has since ended/);
    expect(launch.reasons.join(' ')).toMatch(/output 204–215 was restricted/);
  });

  it('consent withdrawn after release: a notBefore restriction makes every live use a takedown', () => {
    const base = racing().campaign;
    const r = base.restrictions[0]!;
    const { before: _b, ...withdrawn } = { ...r, id: 'consent-withdrawn', notBefore: '2026-12-21T00:00:00Z' };
    const c = setAsOf({ ...base, restrictions: [withdrawn] }, '2026-12-22T09:00:00Z');
    const s = status(c);
    expect(s['launch']).toBe('takedown-required');
    expect(s['short']).toBe('takedown-required');
    expect(s['bts']).toBe('takedown-required');
    // The same campaign in planning mode: all releases precede the withdrawal, so nothing is held.
    expect(Object.values(status({ ...base, restrictions: [withdrawn] }))).not.toContain('hold');
  });

  it('a published delivery is never offered a reschedule', () => {
    const c = setAsOf(racing().campaign, '2026-12-20T17:50:00+05:30');
    const plan = planRepairs(c, { mode: 'allow-rescheduling' });
    expect(plan.candidates.filter((x) => x.kind === 'reschedule').map((x) => x.id)).not.toContain('reschedule:short');
    expect(plan.requirements.map((r) => r.deliveryId)).toContain('launch');
  });

  it('setAsOf validates the instant and can be cleared', () => {
    expect(() => setAsOf(racing().campaign, '2026-12-20 17:50')).toThrow();
    expect(setAsOf(setAsOf(racing().campaign, '2026-12-20T17:50:00Z'), null).asOf).toBeUndefined();
  });
});
