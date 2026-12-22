import { describe, expect, it } from 'vitest';
import { policyApplies } from '../src/index.ts';
import { delivery, restriction } from './synthetic.ts';

const R = (o = {}) => restriction({ before: undefined, ...o });

describe('policyApplies', () => {
  it('a restriction with no limits always applies and says so', () => {
    const p = policyApplies(R(), delivery());
    expect(p.applies).toBe(true);
    expect(p.reasons).toEqual(['restriction has no time, region or outlet limits']);
  });

  it('territories scope the restriction to listed regions', () => {
    const r = R({ territories: ['US', 'GB'] });
    expect(policyApplies(r, delivery({ region: 'GB' }))).toMatchObject({ applies: true, reasons: ['region GB is restricted'] });
    const out = policyApplies(r, delivery({ region: 'FR' }));
    expect(out.applies).toBe(false);
    expect(out.reasons.join(' ')).toMatch(/region FR is not in US, GB/);
  });

  it('"*" matches every region and an empty list means no territory limit', () => {
    expect(policyApplies(R({ territories: ['*'] }), delivery({ region: 'JP' })).applies).toBe(true);
    expect(policyApplies(R({ territories: [] }), delivery({ region: 'JP' })).applies).toBe(true);
  });

  it('outlets scope the restriction to listed outlets', () => {
    const r = R({ outlets: ['tv'] });
    expect(policyApplies(r, delivery({ outlet: 'tv' })).applies).toBe(true);
    const out = policyApplies(r, delivery({ outlet: 'web' }));
    expect(out.applies).toBe(false);
    expect(out.reasons.join(' ')).toMatch(/outlet web is not in tv/);
  });

  it('a region match does not rescue an outlet miss, and the reverse', () => {
    const r = R({ territories: ['GB'], outlets: ['tv'] });
    expect(policyApplies(r, delivery({ region: 'GB', outlet: 'web' })).applies).toBe(false);
    expect(policyApplies(r, delivery({ region: 'FR', outlet: 'tv' })).applies).toBe(false);
    expect(policyApplies(r, delivery({ region: 'GB', outlet: 'tv' })).applies).toBe(true);
  });

  it('notBefore starts the restriction at that instant, inclusive', () => {
    const r = R({ notBefore: '2026-06-01T10:00:00Z' });
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T09:59:59Z' }))).toMatchObject({ applies: false, reasons: ['publishes before the restriction starts'] });
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T10:00:00Z' })).applies).toBe(true);
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T10:00:01Z' })).applies).toBe(true);
  });

  it('the lift is exclusive: publishing exactly at it is outside the restriction', () => {
    const r = R({ before: '2026-06-01T12:00:00Z' });
    const before = policyApplies(r, delivery({ publishAt: '2026-06-01T11:59:59Z' }));
    expect(before.applies).toBe(true);
    expect(before.reasons[0]).toBe('publishes 1 s before the restriction lifts');
    const exact = policyApplies(r, delivery({ publishAt: '2026-06-01T12:00:00Z' }));
    expect(exact.applies).toBe(false);
    expect(exact.reasons[0]).toMatch(/exactly at the lift time/);
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T12:00:01Z' })).applies).toBe(false);
  });

  it('the lift compares absolute instants across offsets', () => {
    const r = R({ before: '2026-06-01T17:30:00+05:30' });
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T12:00:00Z' })).applies).toBe(false);
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T11:59:59Z' })).applies).toBe(true);
  });

  it('a window (notBefore and before) applies only inside it', () => {
    const r = R({ notBefore: '2026-06-01T10:00:00Z', before: '2026-06-01T12:00:00Z' });
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T09:00:00Z' })).applies).toBe(false);
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T11:00:00Z' })).applies).toBe(true);
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T12:00:00Z' })).applies).toBe(false);
  });

  it('an override instant replaces the delivery publish time', () => {
    const r = R({ before: '2026-06-01T12:00:00Z' });
    const d = delivery({ publishAt: '2026-06-01T10:00:00Z' });
    expect(policyApplies(r, d).applies).toBe(true);
    expect(policyApplies(r, d, '2026-06-01T13:00:00Z').applies).toBe(false);
  });

  it('formats long deltas in hours and minutes', () => {
    const r = R({ before: '2026-06-01T12:00:00Z' });
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T08:30:00Z' })).reasons[0]).toBe('publishes 3 h 30 min before the restriction lifts');
    expect(policyApplies(r, delivery({ publishAt: '2026-06-01T11:58:30Z' })).reasons[0]).toBe('publishes 1 min 30 s before the restriction lifts');
  });
});
