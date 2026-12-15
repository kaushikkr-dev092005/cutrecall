import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyzeCampaign, loadSample, planRepairs, resolveFrame, type SampleBundle } from '../src/index.ts';
import { bundle, root } from './helpers.ts';

const B = bundle('documentary');
const labels = JSON.parse(readFileSync(resolve(root, 'fixtures', 'documentary', 'labels.json'), 'utf8')).outputSpans as Record<string, [number, number][]>;
const fileOf: Record<string, string> = { documentary: 'doc-v2', trailer: 'trailer-v1', short: 'short-v1', reel: 'reel-v1', insta: 'insta-v1', regional: 'regional-v1', sponsor: 'sponsor-v1' };

describe('independent second project: Harbour Lights (no code changes, generic OTIO metadata only)', () => {
  const { campaign } = loadSample(B);
  const a = analyzeCampaign(campaign);
  const by = Object.fromEntries(a.deliveries.map((d) => [d.delivery.id, d]));

  it('imports at an exact 24000/1001 rate with nested stacks, transitions, reverse, freeze and half-speed', () => {
    const doc = campaign.edits.find((e) => e.id === 'documentary' && e.revision === 1)!;
    expect(doc.rate).toEqual({ num: 24000, den: 1001 });
    expect(doc.placements.some((p) => p.child.kind === 'edit')).toBe(true);
    expect(doc.placements.some((p) => p.certainty === 'uncertain')).toBe(true); // dissolve handles
    expect(campaign.edits.some((e) => e.placements.some((p) => p.mapping.kind === 'reverse'))).toBe(true);
    expect(campaign.edits.some((e) => e.placements.some((p) => p.mapping.kind === 'freeze'))).toBe(true);
    expect(campaign.edits.some((e) => e.placements.some((p) => p.mapping.kind === 'linear' && p.mapping.r.den === 2))).toBe(true);
  });

  it('engine-predicted affected output frames equal the decoded-pixel labels for every render', () => {
    for (const [id, file] of Object.entries(fileOf)) {
      const d = by[id]!;
      const spans = [...d.violations, ...d.outsidePolicy].flatMap((f) => f.outputSpans).map((s) => [s.start, s.end]);
      expect(spans, id).toEqual(labels[file]);
    }
  });

  it('Generational Recall: the re-cut documentary is clean but five derived campaigns still carry the frames', () => {
    expect(by['documentary']!.violations.length).toBe(0);
    const held = a.deliveries.filter((d) => d.status === 'hold').map((d) => d.delivery.id).sort();
    expect(held).toEqual(['insta', 'reel', 'short', 'sponsor', 'trailer']);
    expect(by['regional']!.status).toBe('ready-under-checked-rules'); // trims the frames away, keeps approval
    expect(by['regional']!.approvals.valid.length).toBe(1);
    expect(by['insta']!.approvals.expired.length).toBe(1); // recursive invalidation
  });

  it('traces one frame across three generations', () => {
    const t = resolveFrame(a.index, 'insta@1', 8);
    expect(t.kind).toBe('asset');
    if (t.kind !== 'asset') return;
    expect(t.asset).toBe('ferry_a@1');
    expect(t.frame).toBe(300);
    expect(t.path.map((s) => s.viaArtifact?.artifactId ?? null)).toEqual(['trailer-v1', 'doc-v1', null]);
    expect(t.path.map((s) => s.outFrame)).toEqual([8, 8, 108]);
  });

  it('decoded frames of every generation match the multi-generation map', () => {
    for (const d of a.deliveries) expect(d.verification.state, d.delivery.id).toBe('decoded-match');
  });

  it('missing manifest produces review for that branch only', () => {
    const withheld = loadSample({ ...B, withholdManifests: ['trailer-v1.mp4'] } as SampleBundle).campaign;
    const x = analyzeCampaign(withheld);
    const s = Object.fromEntries(x.deliveries.map((d) => [d.delivery.id, d.status]));
    expect(s['insta']).toBe('review-required');
    expect(s['regional']).toBe('review-required');
    expect(s['sponsor']).toBe('review-required');
    expect(s['short']).toBe('hold'); // other branch unaffected
    expect(x.deliveries.find((d) => d.delivery.id === 'insta')!.reviews[0]!.issue.code).toBe('lineage-missing');
  });

  it('a corrupted parent hash produces lineage mismatch', () => {
    const c = loadSample(B).campaign;
    const broken = { ...c, manifests: c.manifests.map((m) => (m.artifactId === 'trailer-v1' ? { ...m, parents: m.parents.map((p) => ({ ...p, manifestDigest: '0'.repeat(64) })) } : m)) };
    const x = analyzeCampaign(broken);
    expect(x.lineageIssues.some((i) => i.code === 'lineage-parent-mismatch')).toBe(true);
    expect(x.deliveries.find((d) => d.delivery.id === 'insta')!.reviews[0]!.issue.code).toBe('lineage-parent-mismatch');
  });

  it('cross-generation repair compares fixing upstream with re-conforming each derived cut', () => {
    const plan = planRepairs(campaign);
    expect(plan.solve.status).toBe('optimal');
    expect(plan.after!.holds).toEqual([]);
    expect(plan.after!.newViolations).toEqual([]);
    const ids = plan.candidates.map((x) => x.id);
    expect(ids).toContain('substitute:documentary@1/t0.i1:ferry_alt'); // root: fix the parent edit, re-export every descendant
    expect(ids).toContain('reconform:trailer@1/t0.i0:doc-v2'); // leaf: swap the trailer onto the corrected render
    expect(ids.some((x) => x.startsWith('reconform:insta@1'))).toBe(false); // trailer-v1 has no clean newer render
    // With one unit per distinct re-export: root = 2 + 7 exports = 9, leaves = 2+4 + 2+1 + 1+1 = 11.
    expect(plan.solve.cost).toBe(9);
    expect(plan.chosen.map((x) => x.id)).toEqual(['substitute:documentary@1/t0.i1:ferry_alt']);
    expect(plan.runnerUp!.cost).toBe(11);
    // Edit costs only: the root fix (2) beats per-cut fixes (2 + 2 + 1).
    const leafy = planRepairs(campaign, { costs: { substitute: 2, reExport: 0 } });
    expect(leafy.solve.cost).toBe(2);
    const expensiveRoot = planRepairs(campaign, { excluded: ['substitute:documentary@1/t0.i1:ferry_alt'] });
    expect(expensiveRoot.chosen.map((x) => x.id).sort()).toEqual(['reconform:reel@1/t0.i0:doc-v2', 'reconform:trailer@1/t0.i0:doc-v2', 'slip:short@1/t0.i0:12']);
  });
});
