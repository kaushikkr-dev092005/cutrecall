import { describe, expect, it } from 'vitest';
import {
  addDelivery, analyzeCampaign, approve, attachRender, nextRevision, removeDelivery, setAsOf, setLocked, setRegionOutlet, setRestrictionLift,
} from '../src/index.ts';
import { RENDER_SHA, camp, delivery, editOf, manifestFor, place, restriction } from './synthetic.ts';

const reviewer = { name: 'Priya', accountId: 'acc-1' };

describe('campaign ops are pure', () => {
  it('setRestrictionLift sets the lift and bumps the revision without mutating the input', () => {
    const c = camp();
    const c2 = setRestrictionLift(c, 'r', '2026-06-01T09:00:00Z');
    expect(c2.restrictions[0]).toMatchObject({ before: '2026-06-01T09:00:00Z', revision: 2 });
    expect(c.restrictions[0]).toMatchObject({ before: '2026-06-01T12:00:00Z', revision: 1 });
    expect(analyzeCampaign(c2).deliveries[0]!.status).not.toBe('hold');
  });

  it('setRestrictionLift refuses an unreadable instant', () => {
    expect(() => setRestrictionLift(camp(), 'r', 'not a time')).toThrow();
  });

  // setRestrictionSpan throws for an unknown id; setRestrictionLift silently returns an unchanged campaign
  // (ops.ts is outside this lane, so the inconsistency is recorded here rather than fixed).
  it.fails('setRestrictionLift refuses an unknown restriction like setRestrictionSpan does', () => {
    expect(() => setRestrictionLift(camp(), 'missing', '2026-06-01T09:00:00Z')).toThrow();
  });

  it('setAsOf sets, replaces and clears the clock', () => {
    const c = setAsOf(camp(), '2026-06-01T11:00:00Z');
    expect(c.asOf).toBe('2026-06-01T11:00:00Z');
    expect(setAsOf(c, '2026-06-01T13:00:00Z').asOf).toBe('2026-06-01T13:00:00Z');
    const cleared = setAsOf(c, null);
    expect('asOf' in cleared).toBe(false);
    expect(c.asOf).toBe('2026-06-01T11:00:00Z');
    expect(() => setAsOf(camp(), 'later')).toThrow();
  });

  it('setRegionOutlet changes where a delivery publishes and rejects an unknown delivery', () => {
    const c = setRegionOutlet(camp(), 'd', 'US', 'tv');
    expect(c.deliveries[0]).toMatchObject({ region: 'US', outlet: 'tv' });
    expect(() => setRegionOutlet(camp(), 'nope', 'US', 'tv')).toThrow(/Unknown delivery nope/);
    const scoped = camp({ restrictions: [restriction({ territories: ['US'] })] });
    expect(analyzeCampaign(scoped).deliveries[0]!.status).not.toBe('hold');
    expect(analyzeCampaign(setRegionOutlet(scoped, 'd', 'US', 'web')).deliveries[0]!.status).toBe('hold');
  });

  it('nextRevision is one past the highest loaded revision, and 1 for a new timeline', () => {
    const c = camp({ edits: [editOf('e', 1, []), editOf('e', 4, []), editOf('e', 2, []), editOf('x', 9, [])] });
    expect(nextRevision(c, 'e')).toBe(5);
    expect(nextRevision(c, 'x')).toBe(10);
    expect(nextRevision(c, 'new')).toBe(1);
  });

  it('addDelivery appends, refuses a duplicate id and an unreadable publish time', () => {
    const c = addDelivery(camp(), delivery({ id: 'd2', label: 'Second' }));
    expect(c.deliveries.map((d) => d.id)).toEqual(['d', 'd2']);
    expect(() => addDelivery(c, delivery({ id: 'd2' }))).toThrow(/already exists/);
    expect(() => addDelivery(c, delivery({ id: 'd3', publishAt: 'tomorrow-ish' }))).toThrow();
  });

  it('removeDelivery drops only that delivery and ignores unknown ids', () => {
    const c = addDelivery(camp(), delivery({ id: 'd2' }));
    expect(removeDelivery(c, 'd').deliveries.map((d) => d.id)).toEqual(['d2']);
    expect(removeDelivery(c, 'zzz').deliveries).toHaveLength(2);
    expect(c.deliveries).toHaveLength(2);
  });

  it('setLocked toggles the lock and rejects an unknown delivery', () => {
    const c = setLocked(camp(), 'd', true);
    expect(c.deliveries[0]!.locked).toBe(true);
    expect(setLocked(c, 'd', false).deliveries[0]!.locked).toBe(false);
    expect(() => setLocked(camp(), 'nope', true)).toThrow(/Unknown delivery/);
  });
});

describe('approve', () => {
  /** A clean, verified delivery: no frames under restriction, render bound to the timeline. */
  const clean = () => {
    const base = camp({ restrictions: [restriction({ span: { start: 500, end: 510 } })] });
    const c = camp({ restrictions: base.restrictions, manifests: [manifestFor(base.edits[0]!)] });
    return attachRender(c, 'd', RENDER_SHA, 'r.mov', 'ed', '2026-06-01T01:00:00Z');
  };

  it('is refused while the delivery is on hold', () => {
    expect(() => approve(camp(), 'd', reviewer, 'picture', '2026-06-01T02:00:00Z')).toThrow(/Cannot approve: .*Hold/);
  });

  it('is refused for an unknown delivery', () => {
    expect(() => approve(clean(), 'nope', reviewer, 'picture', '2026-06-01T02:00:00Z')).toThrow(/Unknown delivery nope/);
  });

  it('is refused without a verified render', () => {
    const c = camp({ restrictions: [restriction({ span: { start: 500, end: 510 } })] });
    expect(() => approve(c, 'd', reviewer, 'picture', '2026-06-01T02:00:00Z')).toThrow(/Cannot approve: Replacement awaiting verification|Cannot approve: No render attached/);
  });

  it('is refused for a stale export', () => {
    const c = clean();
    const moved = { ...c, edits: [editOf('e', 1, [place(0, 40, { kind: 'asset', id: 'src', revision: 1 })], 40)] };
    expect(() => approve(moved, 'd', reviewer, 'picture', '2026-06-01T02:00:00Z')).toThrow(/Cannot approve/);
  });

  it('is refused when the campaign changed after the reviewer opened it', () => {
    expect(() => approve(clean(), 'd', reviewer, 'picture', '2026-06-01T02:00:00Z', 'f'.repeat(64))).toThrow(/Stale approval/);
  });

  it('is refused for a live delivery that needs a takedown', () => {
    expect(() => approve(setAsOf(camp(), '2026-06-01T11:00:00Z'), 'd', reviewer, 'picture', '2026-06-01T11:05:00Z')).toThrow(/Cannot approve: Published: takedown required/);
  });

  it('records an approval bound to the digests reviewed, and it makes the delivery ready', () => {
    const c = clean();
    const a = analyzeCampaign(c);
    expect(a.deliveries[0]!.status).toBe('awaiting-approval');
    const approved = approve(c, 'd', reviewer, 'picture', '2026-06-01T02:00:00Z', a.campaignDigest);
    expect(c.approvals).toHaveLength(0);
    expect(approved.approvals).toHaveLength(1);
    expect(approved.approvals[0]).toMatchObject({
      deliveryId: 'd', scope: 'picture', decision: 'approved', reviewer,
      subject: { editKey: 'e@1', artifactSha256: RENDER_SHA, publishAt: '2026-06-01T10:00:00Z', findingsDigest: a.deliveries[0]!.findingsDigest },
    });
    expect(analyzeCampaign(approved).deliveries[0]!.status).toBe('ready-under-checked-rules');
  });

  it('an approval expires when the schedule changes afterwards', () => {
    const approved = approve(clean(), 'd', reviewer, 'picture', '2026-06-01T02:00:00Z');
    const moved = { ...approved, deliveries: approved.deliveries.map((d) => ({ ...d, publishAt: '2026-06-01T09:00:00Z' })) };
    const d = analyzeCampaign(moved).deliveries[0]!;
    expect(d.status).toBe('awaiting-approval');
    expect(d.approvals.expired[0]!.reasons.join(' ')).toMatch(/schedule changed/);
  });
});
