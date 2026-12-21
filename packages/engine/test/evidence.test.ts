import { describe, expect, it } from 'vitest';
import { analyzeCampaign, approve, attachRender, buildEvidence, planRepairs, setAsOf } from '../src/index.ts';
import { racing } from './helpers.ts';
import { RENDER_SHA, camp, manifestFor, restriction } from './synthetic.ts';

const GEN = '2026-06-01T00:00:00Z';
const report = (c = camp(), extras = {}) => buildEvidence(c, analyzeCampaign(c), undefined, { generatedAt: GEN, ...extras });

const clean = () => {
  const base = camp({ restrictions: [restriction({ span: { start: 500, end: 510 } })] });
  return attachRender(camp({ restrictions: base.restrictions, manifests: [manifestFor(base.edits[0]!)] }), 'd', RENDER_SHA, 'r.mov', 'ed', GEN);
};

describe('buildEvidence', () => {
  it('a hold makes the report incomplete and says why', () => {
    const { json, markdown } = report();
    expect(json.complete).toBe(false);
    expect(json.incompleteBecause.join(' ')).toMatch(/d: 10 restricted frames at output 10–19/);
    expect(json.incompleteBecause.join(' ')).toMatch(/d: No render attached/);
    expect(markdown).toMatch(/> \*\*INCOMPLETE\.\*\*/);
  });

  it('a clean, verified, unreviewed delivery is still incomplete until approved', () => {
    const { json } = report(clean());
    expect(json.complete).toBe(false);
    expect(json.incompleteBecause).toEqual(['d: Needs picture approval']);
  });

  it('an approved clean delivery is complete, and a hand-made approval for another picture is not', () => {
    const c = clean();
    const approved = approve(c, 'd', { name: 'P' }, 'picture', GEN);
    expect(report(approved).json).toMatchObject({ complete: true, incompleteBecause: [] });
    const forged = { ...c, approvals: approved.approvals.map((x) => ({ ...x, subject: { ...x.subject, pictureDigest: 'x' } })) };
    expect(report(forged).json.complete).toBe(false);
  });

  it('integrations that are not verified make the report incomplete', () => {
    const r = report(clean(), { integrations: { jira: 'verified', graph: 'unverified', confluence: 'failed' } });
    expect(r.json.incompleteBecause).toEqual(expect.arrayContaining(['integration graph: unverified', 'integration confluence: failed']));
    expect(r.json.incompleteBecause).not.toContain('integration jira: verified');
    expect(r.json.integrations).toEqual({ jira: 'verified', graph: 'unverified', confluence: 'failed' });
  });

  it('a live delivery does not need a render to be complete, but a takedown does count', () => {
    const live = report(setAsOf(camp({ restrictions: [] }), '2026-06-02T00:00:00Z')).json;
    expect(live.complete).toBe(true);
    const takedown = report(setAsOf(camp(), '2026-06-01T11:00:00Z')).json;
    expect(takedown.complete).toBe(false);
    expect(takedown.incompleteBecause[0]).toMatch(/Live since/);
    expect(report(setAsOf(camp(), '2026-06-01T11:00:00Z')).markdown).toMatch(/Publication clock simulation as of 2026-06-01T11:00:00Z/);
  });

  it('labels an unsaved simulation and carries the saved revision', () => {
    const plain = report();
    expect(plain.json.simulation).toBe(false);
    expect(plain.markdown).not.toMatch(/Unsaved simulation/);
    expect(plain.json.savedRevision).toBeUndefined();
    const sim = report(camp(), { simulation: true, savedRevision: 7 });
    expect(sim.json.simulation).toBe(true);
    expect(sim.json.savedRevision).toBe(7);
    expect(sim.markdown).toMatch(/\*\*Unsaved simulation\.\*\*/);
    expect(sim.markdown).toMatch(/Saved revision 7\./);
  });

  it('labels sample data', () => {
    expect(report().markdown).toMatch(/Sample data\. Media, people and policy are fictional\./);
    expect(report(camp({ synthetic: false })).markdown).not.toMatch(/Sample data/);
  });

  it('the report digest is stable for identical inputs and sensitive to every input', () => {
    const a = report().json.reportDigest;
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(report().json.reportDigest).toBe(a);
    expect(buildEvidence(camp(), analyzeCampaign(camp()), undefined, { generatedAt: '2026-06-01T00:00:01Z' }).json.reportDigest).not.toBe(a);
    expect(report(camp(), { simulation: true }).json.reportDigest).not.toBe(a);
    expect(report(camp({ label: 'other' })).json.reportDigest).not.toBe(a);
    expect(report(camp(), { integrations: { jira: 'verified' } }).json.reportDigest).not.toBe(a);
  });

  it('the report digest excludes itself and the markdown mentions its prefix', () => {
    const { json, markdown } = report();
    expect(markdown).toContain(json.reportDigest.slice(0, 16));
    expect(markdown).toContain(json.campaign.digest.slice(0, 16));
  });

  it('includes the repair plan with its cost note when a plan is given', () => {
    const c = racing().campaign;
    const { json, markdown } = buildEvidence(c, analyzeCampaign(c), planRepairs(c), { generatedAt: GEN });
    const repair = json.repair as { status: string; note: string; chosen: unknown[] };
    expect(repair.status).toMatch(/optimal|best-found/);
    expect(repair.note).toMatch(/do not represent money/);
    expect(repair.chosen.length).toBeGreaterThan(0);
    expect(markdown).toMatch(/## Repair plan/);
    expect(report().json.repair).toBeUndefined();
  });

  // An infeasible plan has cost Infinity, which canonical JSON refuses; the report must carry null instead of throwing.
  it('builds a report even when the repair plan is infeasible', () => {
    const c = camp();
    const plan = planRepairs(c);
    expect(plan.solve.status).toBe('infeasible');
    expect(() => buildEvidence(c, analyzeCampaign(c), plan, { generatedAt: GEN })).not.toThrow();
    const out = buildEvidence(c, analyzeCampaign(c), plan, { generatedAt: GEN });
    expect(out.json.repair).toMatchObject({ status: 'infeasible', cost: null, lowerBound: null });
    expect(out.markdown).toContain('No plan covers every hold');
    expect(JSON.parse(JSON.stringify(out.json)).reportDigest).toBe(out.json.reportDigest);
  });
});
