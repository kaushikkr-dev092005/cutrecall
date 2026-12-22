import { describe, expect, it } from 'vitest';
import { analyzeCampaign, attachRender, buildEvidence, linkDelivery, setDeliveryEdit, clearanceByIssue, releaseGate, setAsOf, setRestrictionSpan, type WorkLink } from '../src/index.ts';
import { racing } from './helpers.ts';

const map: WorkLink[] = [
  { issueKey: 'KAN-1', deliveryId: 'launch', source: 'manual' },
  { issueKey: 'KAN-2', deliveryId: 'bumper', source: 'manual' },
  { issueKey: 'KAN-3', deliveryId: 'bts', source: 'manual' },
];
// On the day, ten minutes before the bumper's slot.
const ON_THE_DAY = '2026-12-20T17:45:00+05:30';

describe('release gate', () => {
  it('refuses Published for a held cut, naming the exact frames and the lift time', () => {
    const g = releaseGate(racing().campaign, 'KAN-1', { now: ON_THE_DAY, mappings: map });
    expect(g.allow).toBe(false);
    expect(g.lines[0]!.clearance).toBe('Hold');
    expect(g.message).toContain('Launch film is on Hold');
    expect(g.message).toContain('output frames 204–215 show cam07@1 frames 240–251');
    expect(g.message).toContain('lifts 2026-12-20 18:00 +05:30 (12:30 UTC)');
  });

  it('allows a clear cut at its planned time, and refuses the same cut once +1 frame reaches it', () => {
    const c = racing().campaign;
    expect(releaseGate(c, 'KAN-2', { now: '2026-12-20T17:55:00+05:30', mappings: map }).allow).toBe(true);
    const g = releaseGate(setRestrictionSpan(c, 'embargo-7', 240, 253), 'KAN-2', { now: '2026-12-20T17:55:00+05:30', mappings: map });
    expect(g.allow).toBe(false);
    expect(g.message).toContain('output frames 24 show cam07@1 frames 252');
  });

  it('refuses an early publication that would fall inside the embargo, even for a cut cleared at its planned time', () => {
    const c = racing().campaign;
    expect(analyzeCampaign(c).deliveries.find((d) => d.delivery.id === 'bts')!.status).toBe('ready-under-checked-rules');
    const early = releaseGate(c, 'KAN-3', { now: ON_THE_DAY, mappings: map });
    expect(early.allow).toBe(false);
    expect(early.message).toMatch(/Publishing it now would show restricted frames at output 108–119/);
    expect(releaseGate(c, 'KAN-3', { now: '2026-12-20T18:15:00+05:30', mappings: map }).allow).toBe(true);
  });

  it('refuses a stale export and a missing approval with the reason', () => {
    const c = racing().campaign;
    const noRender = { ...c, deliveries: c.deliveries.map((d) => (d.id === 'bumper' ? (({ render: _r, ...rest }) => rest)(d) : d)) };
    const g = releaseGate(noRender, 'KAN-2', { now: '2026-12-20T17:55:00+05:30', mappings: map });
    expect(g.allow).toBe(false);
    expect(g.lines[0]!.clearance).toBe('Awaiting render');
    const noApproval = { ...c, approvals: c.approvals.filter((a) => a.deliveryId !== 'bumper') };
    expect(releaseGate(noApproval, 'KAN-2', { now: '2026-12-20T17:55:00+05:30', mappings: map }).lines[0]!.clearance).toBe('Awaiting approval');
  });

  it('refuses a cut with restricted frames even when the saved clock simulates it as already public', () => {
    // The simulated clock is a planning view. The gate decides on real time, so the cut is on Hold.
    const c = setAsOf(racing().campaign, '2026-12-20T17:50:00+05:30');
    const g = releaseGate(c, 'KAN-1', { now: '2026-12-20T17:50:00+05:30', mappings: map });
    expect(g.lines[0]!.clearance).toBe('Hold');
    expect(g.allow).toBe(false);
  });

  it('lets unrelated work items through untouched', () => {
    const g = releaseGate(racing().campaign, 'KAN-99', { now: ON_THE_DAY, mappings: map });
    expect(g.allow).toBe(true);
    expect(g.lines).toEqual([]);
  });

  it('reports one clearance per work item, the most severe when it covers several deliveries', () => {
    const c = racing().campaign;
    const both = [...map, { issueKey: 'KAN-2', deliveryId: 'launch', source: 'manual' as const }];
    const v = clearanceByIssue(c, analyzeCampaign(c), both);
    expect(v.get('KAN-1')).toBe('Hold');
    expect(v.get('KAN-2')).toBe('Hold');
    expect(clearanceByIssue(c, analyzeCampaign(c), map).get('KAN-2')).toBe('Clear');
  });
});

it('derives direct sample render provenance from the imported alternate and verifies all teaser frames', () => {
  const { campaign } = racing();
  const movie = campaign.manifests.find(m => m.fileName === 'teaser-v2.mp4')!;
  expect(movie.sources).toEqual([{ id: 'alt02', revision: 1 }]);
  const linked = linkDelivery(campaign, 'teaser', 'LIV-5', 'manual');
  const fixed = attachRender(setDeliveryEdit(linked, 'teaser', movie.edit), 'teaser', movie.sha256, movie.fileName!, 'editor', campaign.mediaReports[0]!.generatedAt);
  expect(analyzeCampaign(fixed).deliveries.find(d => d.delivery.id === 'teaser')!.verification)
    .toMatchObject({ state: 'decoded-match', framesCompared: 84 });
});

describe('render evidence that is only a manifest claim', () => {
  // Without the bumper render's decoded media report, the file is bound to its timeline by SHA-256 only.
  const hashBound = () => {
    const c = racing().campaign;
    const sha = c.deliveries.find((d) => d.id === 'bumper')!.render!.artifactSha256;
    return { ...c, mediaReports: c.mediaReports.filter((r) => r.sha256 !== sha) };
  };
  const WORDING = 'render is hash-bound only: its SHA-256 matches a render manifest, but its frames were not decoded, so its content is the manifest\'s claim';

  it('says so in the gate message when it allows the transition', () => {
    const c = hashBound();
    expect(analyzeCampaign(c).deliveries.find((d) => d.delivery.id === 'bumper')!.verification.state).toBe('hash-bound');
    const g = releaseGate(c, 'KAN-2', { now: '2026-12-20T17:55:00+05:30', mappings: map });
    expect(g.allow).toBe(true);
    expect(g.message).toBe(`Sponsor bumper: Clear (${WORDING})`);
  });

  it('says so in a refusal too', () => {
    const c = hashBound();
    const g = releaseGate({ ...c, approvals: c.approvals.filter((a) => a.deliveryId !== 'bumper') }, 'KAN-2', { now: '2026-12-20T17:55:00+05:30', mappings: map });
    expect(g.allow).toBe(false);
    expect(g.message).toContain(`approval of the verified render before publishing. The ${WORDING}.`);
  });

  it('does not say so for a decoded match', () => {
    const g = releaseGate(racing().campaign, 'KAN-2', { now: '2026-12-20T17:55:00+05:30', mappings: map });
    expect(g.message).toBe('Sponsor bumper: Clear');
  });

  it('says so in the evidence report', () => {
    const c = hashBound();
    const a = analyzeCampaign(c);
    const { json, markdown } = buildEvidence(c, a, undefined, { generatedAt: '2026-12-20T12:00:00Z' });
    const bumper = json.deliveries.find((d) => (d as { id: string }).id === 'bumper') as { render: { state: string; label: string; message: string } };
    expect(bumper.render).toMatchObject({ state: 'hash-bound', label: 'Hash-bound render', message: expect.stringContaining('Pixels were not decoded, so content is trusted from the manifest') });
    expect(markdown).toContain('- Render check: Hash-bound render. Byte-identical to a known render of this exact timeline. Pixels were not decoded, so content is trusted from the manifest.');
  });
});
