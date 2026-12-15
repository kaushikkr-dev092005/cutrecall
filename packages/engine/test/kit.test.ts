import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  addEdits,
  analyzeCampaign,
  approve,
  attachRender,
  decodedSourceSpans,
  importBundledTimeline,
  linkDelivery,
  markLinkRemoved,
  planRepairs,
  setDeliveryEdit,
  setPublishAt,
  setRestrictionSpan,
  type Campaign,
} from '../src/index.ts';
import { bundle, racing, root } from './helpers.ts';

const B = bundle('racing');

function withVersion(c: Campaign, id: string, v: number): Campaign {
  const res = importBundledTimeline(B, `${id}-v${v}.otio`);
  if (!res.ok) throw new Error('import failed');
  return setDeliveryEdit(addEdits(c, res.edits), id, { id: res.root.id, revision: res.root.revision });
}

function scenario(end: number, versions: Record<string, string> = {}, publishAt: Record<string, string> = {}): Campaign {
  let c = racing().campaign;
  c = setRestrictionSpan(c, 'embargo-7', 240, end);
  for (const [id, v] of Object.entries(versions)) c = withVersion(c, id, Number(v.slice(1)));
  for (const [id, t] of Object.entries(publishAt)) c = setPublishAt(c, id, t);
  return c;
}

function blocked(c: Campaign): Record<string, [number, number]> {
  const a = analyzeCampaign(c);
  const out: Record<string, [number, number]> = {};
  for (const d of a.deliveries) {
    if (!d.violations.length) continue;
    expect(d.affectedSpans.length).toBe(1);
    out[d.delivery.id] = [d.affectedSpans[0]!.start, d.affectedSpans[0]!.end];
  }
  return out;
}

describe('reference fixture, reproduced from OTIO inputs', () => {
  it('opening state: two holds, bumper adjacent, bts outside the embargo', () => {
    const c = racing().campaign;
    const a = analyzeCampaign(c);
    expect(blocked(c)).toEqual({ launch: [204, 216], short: [60, 72] });
    const by = Object.fromEntries(a.deliveries.map((d) => [d.delivery.id, d]));
    expect(by['launch']!.status).toBe('hold');
    expect(by['short']!.status).toBe('hold');
    expect(by['bumper']!.status).toBe('ready-under-checked-rules');
    expect(by['bts']!.status).toBe('ready-under-checked-rules');
    expect(by['bts']!.outsidePolicy.length).toBe(1);
    expect(by['bts']!.outsidePolicy[0]!.outputSpans).toEqual([{ start: 96 + 12, end: 96 + 24 }]);
    expect(by['launch']!.violations[0]!.sourceFrames).toEqual([{ start: 240, end: 252 }]);
    expect(by['launch']!.affectedFrames).toBe(12);
  });

  it('+1 frame: bumper becomes a hold at output frame 24 showing camera frame 252', () => {
    const c = scenario(253);
    expect(blocked(c)).toEqual({ launch: [204, 217], short: [60, 73], bumper: [24, 25] });
    const bumper = analyzeCampaign(c).deliveries.find((d) => d.delivery.id === 'bumper')!;
    expect(bumper.status).toBe('hold');
    expect(bumper.violations[0]!.sourceFrames).toEqual([{ start: 252, end: 253 }]);
    // Approval expires because the findings changed.
    expect(bumper.approvals.expired.length).toBe(1);
  });

  it('a repeated +1 recomputes instead of toggling', () => {
    expect(blocked(scenario(254))).toEqual({ launch: [204, 218], short: [60, 74], bumper: [24, 26] });
  });

  it('one frame only', () => expect(blocked(scenario(241))).toEqual({ launch: [204, 205], short: [60, 61] }));
  it('shared block replaced leaves only the bumper', () => expect(blocked(scenario(253, { launch: 'v2', short: 'v2' }))).toEqual({ bumper: [24, 25] }));
  it('all revised: zero prohibited overlaps', () => expect(blocked(scenario(253, { launch: 'v2', short: 'v2', bumper: 'v2' }))).toEqual({}));
  it('a release exactly at the lift time is outside the embargo', () =>
    expect(blocked(scenario(252, {}, { launch: '2026-12-20T18:00:00+05:30' }))).toEqual({ short: [60, 72] }));
  it('bts one second before the lift is affected', () =>
    expect(blocked(scenario(252, {}, { bts: '2026-12-20T12:29:59Z' }))).toEqual({ launch: [204, 216], short: [60, 72], bts: [108, 120] }));
  it('extending again reopens the revised bumper', () =>
    expect(blocked(scenario(254, { launch: 'v2', short: 'v2', bumper: 'v2' }))).toEqual({ bumper: [24, 25] }));

  it('24 end boundaries from 241 to 264', () => {
    for (let end = 241; end <= 264; end++) {
      const b = blocked(scenario(end));
      expect(Object.keys(b).length, `end ${end}`).toBe(end <= 252 ? 2 : 3);
      expect(b['launch']).toEqual([204, 204 + end - 240]);
      expect(b['short']).toEqual([60, 60 + end - 240]);
      if (end > 252) expect(b['bumper']).toEqual([24, 24 + end - 252]);
    }
  });

  it('agrees with every case in the kit answer key (read by the test only)', () => {
    const expected = JSON.parse(readFileSync(resolve(root, 'kit', 'fixtures', 'expected.json'), 'utf8'));
    for (const cs of expected.cases) {
      const c = scenario(cs.endExclusive, cs.versions ?? {}, cs.publishAt ?? {});
      expect(blocked(c), cs.id).toEqual(cs.blockedOutputRanges);
      if (cs.minimumEditCost !== undefined) {
        const plan = planRepairs(c);
        expect(plan.solve.status, cs.id).toBe('optimal');
        expect(plan.solve.cost, cs.id).toBe(cs.minimumEditCost);
      }
    }
  });
});

describe('a Jira relationship changes the decision', () => {
  it('linking the teaser work item adds a delivery, its editor and raises the minimum repair cost', () => {
    const c = racing().campaign;
    expect(c.pendingDeliveries!.map((d) => d.id)).toEqual(['teaser']);
    const before = planRepairs(c);
    const linked = linkDelivery(c, 'teaser', 'LIV-5', 'teamwork-graph');
    const a = analyzeCampaign(linked);
    const teaser = a.deliveries.find((d) => d.delivery.id === 'teaser')!;
    expect(teaser.status).toBe('hold');
    expect(teaser.affectedSpans).toEqual([{ start: 40, end: 52 }]);
    expect(teaser.nextOwner!.name).toBe('Ravi Iyer');
    const after = planRepairs(linked, {}, a);
    expect(before.solve.cost).toBe(3);
    expect(after.solve.cost).toBe(5);
    expect(after.chosen.some((x) => x.deliveries.includes('teaser'))).toBe(true);
  });

  it('removing the link opens reconciliation instead of clearing', () => {
    const linked = linkDelivery(racing().campaign, 'teaser', 'LIV-5', 'teamwork-graph');
    const removed = markLinkRemoved(setRestrictionSpan(linked, 'embargo-7', 0, 1), 'LIV-5');
    const t = analyzeCampaign(removed).deliveries.find((d) => d.delivery.id === 'teaser')!;
    expect(t.status).toBe('review-required');
    expect(t.reasons.join(' ')).toMatch(/reconcile/);
  });
});

describe('repair plans', () => {
  it('opening optimum is the shared edit, cost 3, two re-exports', () => {
    const plan = planRepairs(racing().campaign);
    expect(plan.solve.cost).toBe(3);
    expect(plan.chosen.map((x) => x.kind)).toEqual(['shared-edit']);
    expect(plan.reExports).toEqual(['delivery:launch', 'delivery:short']);
    expect(plan.after!.holds).toEqual([]);
    expect(plan.runnerUp!.cost).toBe(4);
  });

  it('+1 optimum is shared edit plus a one-frame bumper slip, cost 4, with no new violations', () => {
    const plan = planRepairs(scenario(253));
    expect(plan.solve.cost).toBe(4);
    const ids = plan.chosen.map((x) => x.id).sort();
    expect(ids[0]).toBe('shared:shared-reveal:alt02');
    expect(ids[1]).toMatch(/^slip:bumper@1\/.*:1$/);
    expect(ids.length).toBe(2);
    expect(plan.after!.holds).toEqual([]);
    expect(plan.after!.newViolations).toEqual([]);
    // The sandboxed bumper slip equals the editor's real bumper-v2 timeline mapping.
    const derived = plan.after!.campaign.edits.find((e) => e.id === 'bumper' && e.origin === 'derived')!;
    const real = importBundledTimeline(B, 'bumper-v2.otio');
    if (!real.ok) throw new Error();
    expect(derived.placements.map((p) => [p.parentSpan, p.mapping])).toEqual(real.root.placements.map((p) => [p.parentSpan, p.mapping]));
  });

  it('rescheduling mode can delay instead of editing, reported as a schedule change', () => {
    const plan = planRepairs(scenario(253), { mode: 'allow-rescheduling', costs: { reschedule: 0.5 } });
    expect(plan.chosen.some((x) => x.category === 'schedule')).toBe(true);
    // Launch has no latestPublishAt, so it cannot be delayed and still needs an edit.
    expect(plan.chosen.some((x) => x.id === 'reschedule:launch')).toBe(false);
  });

  it('locking a delivery removes repairs that change it', () => {
    const plan = planRepairs(scenario(253), { locked: ['short'] });
    expect(plan.chosen.some((x) => x.deliveries.includes('short'))).toBe(false);
    expect(plan.solve.status).toBe('infeasible');
  });

  it('changing weights changes the plan: per-export cost favors fewer exports', () => {
    const plan = planRepairs(racing().campaign, { costs: { sharedEdit: 5 } });
    expect(plan.solve.cost).toBe(4);
    expect(plan.chosen.map((x) => x.kind)).toEqual(['substitute', 'substitute']);
  });
});

describe('stale export and verification', () => {
  it('every v1 render is an exact decoded match of its timeline', () => {
    const a = analyzeCampaign(racing().campaign);
    let frames = 0;
    for (const d of a.deliveries) {
      expect(d.verification.state, d.delivery.id).toBe('decoded-match');
      frames += d.verification.framesCompared!;
    }
    expect(frames).toBe(240 + 96 + 72 + 144);
  });

  it('corrected timeline with the old movie is a stale export and cannot be approved', () => {
    let c = withVersion(racing().campaign, 'launch', 2);
    const d = analyzeCampaign(c).deliveries.find((x) => x.delivery.id === 'launch')!;
    expect(d.status).toBe('replacement-awaiting-verification');
    expect(d.verification.state).toBe('stale');
    expect(d.verification.label).toBe('Stale export');
    expect(() => approve(c, 'launch', { name: 'Marco Bellini' }, 'picture', '2026-12-20T11:00:00Z')).toThrow(/Stale export/);
    // The old file still physically contains restricted camera frames 240-251 at output 204-215.
    const sha = B.renders.find((r) => r.file === 'launch-v1.mp4')!.sha256;
    const inside = decodedSourceSpans(analyzeCampaign(c).index, sha).filter((x) => x.source.startsWith('cam07@1#'));
    const restricted = inside.filter((x) => { const f = Number(x.source.split('#')[1]); return f >= 240 && f < 252; });
    expect(restricted.map((x) => x.frame)).toEqual(Array.from({ length: 12 }, (_, i) => 204 + i));

    // Supply the right movie: exact decoded match, then human approval, then ready.
    const v2 = B.renders.find((r) => r.file === 'launch-v2.mp4')!;
    c = attachRender(c, 'launch', v2.sha256, v2.file, 'Asha Rao', '2026-12-20T10:00:00Z');
    const d2 = analyzeCampaign(c).deliveries.find((x) => x.delivery.id === 'launch')!;
    expect(d2.verification.state).toBe('decoded-match');
    expect(d2.status).toBe('awaiting-approval');
    const digest = analyzeCampaign(c).campaignDigest;
    c = approve(c, 'launch', { name: 'Marco Bellini' }, 'picture', '2026-12-20T11:00:00Z', digest);
    // launch-v2 no longer uses Camera 07 at all, so no restriction covers any of its sources.
    expect(analyzeCampaign(c).deliveries.find((x) => x.delivery.id === 'launch')!.status).toBe('no-matching-restriction');
  });

  it('an approval is refused when the campaign changed after the reviewer opened it', () => {
    let c = withVersion(racing().campaign, 'launch', 2);
    const v2 = B.renders.find((r) => r.file === 'launch-v2.mp4')!;
    c = attachRender(c, 'launch', v2.sha256, v2.file, 'Asha Rao', '2026-12-20T10:00:00Z');
    const opened = analyzeCampaign(c).campaignDigest;
    const changed = setPublishAt(c, 'launch', '2026-12-20T17:20:00+05:30');
    expect(() => approve(changed, 'launch', { name: 'Marco Bellini' }, 'picture', '2026-12-20T11:00:00Z', opened)).toThrow(/Stale approval/);
  });

  it('a schedule change expires an approval and says why', () => {
    const c = setPublishAt(racing().campaign, 'bumper', '2026-12-20T17:50:00+05:30');
    const d = analyzeCampaign(c).deliveries.find((x) => x.delivery.id === 'bumper')!;
    expect(d.status).toBe('awaiting-approval');
    expect(d.approvals.expired[0]!.reasons.join(' ')).toMatch(/schedule changed/);
  });

  it('an unknown file is unmatched, never verified', () => {
    const c = attachRender(racing().campaign, 'bumper', 'a'.repeat(64), 'final.mp4', 'x', '2026-12-20T10:00:00Z');
    const d = analyzeCampaign(c).deliveries.find((x) => x.delivery.id === 'bumper')!;
    expect(d.verification.state).toBe('unmatched');
    expect(d.status).toBe('replacement-awaiting-verification');
  });
});
