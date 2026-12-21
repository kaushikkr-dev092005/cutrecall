/** The release gate decides on real time. A saved "Simulate as of" clock must never open it. */
import { describe, expect, it } from 'vitest';
import { analyzeCampaign, clearanceByIssue, releaseGate, setAsOf, withoutSimulation, type Campaign, type Restriction, type WorkLink } from '../src/index.ts';
import { racing } from './helpers.ts';

const KEY = 'LIV-1';
const map: WorkLink[] = [{ issueKey: KEY, deliveryId: 'launch', source: 'manual' }];
// Launch publishes 17:30 +05:30 (12:00 UTC); the embargo lifts 18:00 +05:30 (12:30 UTC).
const NOW = '2026-12-20T11:00:00Z';
const AFTER_LIFT = '2026-12-20T13:30:00Z';

const stripEvidence = (c: Campaign): Campaign => ({
  ...c,
  approvals: [],
  deliveries: c.deliveries.map(({ render: _r, ...d }) => d),
});

describe('release gate ignores the simulation clock', () => {
  it('refuses a held delivery even when the saved clock is simulated after the embargo lifts', () => {
    const simulated = setAsOf(racing().campaign, AFTER_LIFT);
    expect(analyzeCampaign(simulated).deliveries.find((d) => d.delivery.id === 'launch')!.status).toBe('published');
    const g = releaseGate(simulated, KEY, { now: NOW, mappings: map });
    expect(g.allow).toBe(false);
    expect(g.lines[0]!.clearance).toBe('Hold');
    expect(g.message).toContain('output frames 204–215 show cam07@1 frames 240–251');
  });

  it('still refuses with every render and approval removed', () => {
    const simulated = setAsOf(stripEvidence(racing().campaign), AFTER_LIFT);
    const g = releaseGate(simulated, KEY, { now: NOW, mappings: map });
    expect(g.allow).toBe(false);
  });

  it('ignores a precomputed analysis made under the simulated clock', () => {
    const simulated = setAsOf(racing().campaign, AFTER_LIFT);
    const g = releaseGate(simulated, KEY, { now: NOW, mappings: map, analysis: analyzeCampaign(simulated) });
    expect(g.allow).toBe(false);
  });

  it('requires a verified render and an approval for a clear delivery whatever the saved clock says', () => {
    const bumper: WorkLink[] = [{ issueKey: 'LIV-2', deliveryId: 'bumper', source: 'manual' }];
    const c = racing().campaign;
    const noApproval = { ...c, approvals: c.approvals.filter((a) => a.deliveryId !== 'bumper') };
    const g = releaseGate(setAsOf(noApproval, AFTER_LIFT), 'LIV-2', { now: '2026-12-20T12:25:00Z', mappings: bumper });
    expect(g.allow).toBe(false);
    expect(g.lines[0]!.clearance).toBe('Awaiting approval');
  });

  it('gives the same decision for every saved clock as for the campaign without one', () => {
    const c = racing().campaign;
    const all: WorkLink[] = c.deliveries.map((d, i) => ({ issueKey: `LIV-${i + 1}`, deliveryId: d.id, source: 'manual' }));
    for (const now of ['2026-12-20T11:00:00Z', '2026-12-20T12:25:00Z', '2026-12-20T12:45:00Z', '2026-12-21T09:00:00Z']) {
      for (const asOf of ['2026-12-20T11:30:00Z', '2026-12-20T12:10:00Z', AFTER_LIFT]) {
        for (const { issueKey } of all) {
          const plain = releaseGate(c, issueKey, { now, mappings: all });
          const simulated = releaseGate(setAsOf(c, asOf), issueKey, { now, mappings: all });
          expect(simulated).toEqual(plain);
        }
      }
    }
    const a = analyzeCampaign(withoutSimulation(setAsOf(c, AFTER_LIFT)));
    expect([...clearanceByIssue(c, a, all)]).toEqual([...clearanceByIssue(c, analyzeCampaign(c), all)]);
  });

  it('withoutSimulation drops only the clock and returns the same object when there is none', () => {
    const c = racing().campaign;
    expect(withoutSimulation(c)).toBe(c);
    const s = withoutSimulation(setAsOf(c, AFTER_LIFT));
    expect('asOf' in s).toBe(false);
    expect(s).toEqual(c);
  });
});

describe('release gate checks the restriction at the instant of publication', () => {
  it('refuses a late publication that falls inside a window opening after the planned time', () => {
    const c = racing().campaign;
    const { before: _b, ...embargo } = c.restrictions[0]!;
    const late: Restriction = { ...embargo, id: 'blackout-9', label: 'Evening blackout', notBefore: '2026-12-20T18:30:00+05:30' };
    const withLate = { ...c, restrictions: [...c.restrictions, late] };
    const bts: WorkLink[] = [{ issueKey: 'LIV-3', deliveryId: 'bts', source: 'manual' }];
    // At its planned slot (18:15) the blackout has not started and the embargo has lifted.
    expect(releaseGate(withLate, 'LIV-3', { now: '2026-12-20T18:15:00+05:30', mappings: bts }).allow).toBe(true);
    const g = releaseGate(withLate, 'LIV-3', { now: '2026-12-20T18:45:00+05:30', mappings: bts });
    expect(g.allow).toBe(false);
    expect(g.message).toMatch(/Publishing it now would show restricted frames at output 108–119/);
  });
});
