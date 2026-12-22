import { describe, expect, it } from 'vitest';
import {
  analyzeCampaign,
  bindPolicyEvidence,
  confluenceBound,
  normalizePolicyText,
  passageOccurrences,
  policyBindingKey,
  policyDependents,
  releaseGate,
  reviewDiff,
  withPolicyReview,
  type Campaign,
  type PolicyEvidence,
  type Restriction,
} from '../src/index.ts';
import { racing } from './helpers.ts';

const evidenceA: PolicyEvidence = { kind: 'confluence', ref: '101', revision: '3', excerpt: 'Hold the new livery until 18:00 IST on 20 December.', link: 'https://example.atlassian.net/wiki/spaces/LEG/pages/101' };

/** Racing plus a second restriction (cam07 frames 280-299) that the bumper depends on. */
function twoPolicies(): Campaign {
  const c = racing().campaign;
  const second: Restriction = {
    id: 'sponsor-b', revision: 1, label: 'Sponsor board', asset: { id: 'cam07', revision: 1 }, span: { start: 280, end: 300 },
    before: '2026-12-21T18:00:00+05:30', reason: 'Sponsor board (sample)', authority: 'Sponsor',
    evidence: { kind: 'confluence', ref: '202', revision: '1', excerpt: 'Sponsor board stays private until 21 December.' },
  };
  return bindPolicyEvidence({ ...c, restrictions: [...c.restrictions, second] }, 'embargo-7', evidenceA, {}, 'Priya Nair');
}

describe('policy text', () => {
  it('normalises whitespace, non-breaking spaces and smart quotes', () => {
    expect(normalizePolicyText('  Hold\u00a0the  “new”\n livery ’til 6 pm ')).toBe('Hold the "new" livery \'til 6 pm');
  });

  it('counts passage occurrences on normalised text', () => {
    expect(passageOccurrences('a  b c. a b c.', 'a b c')).toBe(2);
    expect(passageOccurrences('a b c', 'x')).toBe(0);
  });
});

describe('reviewDiff', () => {
  const head = 'Brand policy. '.repeat(30);
  const tail = ' Contact legal with questions.'.repeat(30);
  const oldText = `${head}Hold the new livery until 18:00 IST on 20 December.${tail}`;

  it('shows the passage surroundings in both versions when the passage is still present', () => {
    const newText = `${head}Hold the new livery until 18:00 IST on 20 December. Also hold the pit board.${tail}`;
    const d = reviewDiff(oldText, newText, evidenceA.excerpt!);
    expect(d.passageFound).toBe(true);
    expect(d.before).toContain('Hold the new livery until 18:00 IST');
    expect(d.after).toContain('Also hold the pit board');
    expect(d.before.length).toBeLessThan(600);
  });

  it('locates the changed region when the passage itself was edited (a moved lift time)', () => {
    const newText = `${head}Hold the new livery until 20:00 IST on 20 December.${tail}`;
    const d = reviewDiff(oldText, newText, evidenceA.excerpt!);
    expect(d.passageFound).toBe(false);
    expect(d.before).toContain('18:00 IST');
    expect(d.after).toContain('20:00 IST');
    expect(d.after).not.toContain('18:00');
  });

  it('caps a wholesale rewrite', () => {
    const d = reviewDiff(oldText, 'x'.repeat(50_000), evidenceA.excerpt!);
    expect(d.after.length).toBeLessThanOrEqual(1202);
    expect(d.truncated).toBe(true);
  });
});

describe('binding a confirmed passage', () => {
  it('stores page id, version, passage and link; the rule changes only when the producer changes it', () => {
    const c = racing().campaign;
    const same = bindPolicyEvidence(c, 'embargo-7', evidenceA, {}, 'Priya Nair');
    const r = same.restrictions[0]!;
    expect(r.evidence).toEqual(evidenceA);
    expect(r.revision).toBe(1);
    expect(r.before).toBe(c.restrictions[0]!.before);
    const moved = bindPolicyEvidence(c, 'embargo-7', evidenceA, { before: '2026-12-20T20:00:00+05:30' }, 'Priya Nair');
    expect(moved.restrictions[0]).toMatchObject({ revision: 2, before: '2026-12-20T20:00:00+05:30', confirmedBy: 'Priya Nair' });
  });

  it('refuses evidence that is not a confirmed Confluence passage', () => {
    const c = racing().campaign;
    expect(() => bindPolicyEvidence(c, 'embargo-7', { ...evidenceA, excerpt: '' }, {}, 'x')).toThrow(/passage/);
    expect(() => bindPolicyEvidence(c, 'embargo-7', { ...evidenceA, ref: 'PAGE' }, {}, 'x')).toThrow(/page ID/);
    expect(() => bindPolicyEvidence(c, 'embargo-7', { ...evidenceA, link: 'javascript:alert(1)' }, {}, 'x')).toThrow(/link/);
    expect(() => bindPolicyEvidence(c, 'missing', evidenceA, {}, 'x')).toThrow(/Unknown restriction/);
    expect(() => bindPolicyEvidence(c, 'embargo-7', evidenceA, { span: { start: 0, end: 99_999 } }, 'x')).toThrow(/Frames/);
  });

  it('lists Confluence-bound restrictions and keys each binding without page text', () => {
    const c = twoPolicies();
    expect(confluenceBound(c).map((r) => r.id)).toEqual(['embargo-7', 'sponsor-b']);
    const key = policyBindingKey(c.restrictions[0]!)!;
    expect(key).toMatch(/^[0-9a-f]{16,}$/);
    expect(key).not.toContain('livery');
    expect(policyBindingKey(racing().campaign.restrictions[0]!)).toBeNull();
  });
});

describe('policyDependents', () => {
  it('a changed lift time source flags only deliveries whose findings use that restriction', () => {
    const c = twoPolicies();
    const a = analyzeCampaign(c);
    const deps = policyDependents(c, a, new Map([['embargo-7', 'passage-missing' as const]]));
    // launch and short show the frames; bts uses them outside the window, so a moved lift time can change it.
    expect(deps.map((d) => d.deliveryId).sort()).toEqual(['bts', 'launch', 'short']);
    for (const d of deps) {
      expect(d.restrictions.map((r) => r.restrictionId)).toEqual(['embargo-7']);
      expect(d.reason).toMatch(/policy source changed — review/);
    }
    expect(deps.find((d) => d.deliveryId === 'bts')!.restrictions[0]!.inWindow).toBe(false);
    // The bumper depends only on the other restriction.
    const other = policyDependents(c, a, ['sponsor-b']);
    expect(other.map((d) => d.deliveryId)).toEqual(['bumper']);
    expect(other.every((d) => d.restrictions.every((r) => r.restrictionId === 'sponsor-b'))).toBe(true);
  });

  it('ignores current sources and unknown ids', () => {
    const c = twoPolicies();
    const a = analyzeCampaign(c);
    expect(policyDependents(c, a, new Map([['embargo-7', 'current' as const]]))).toEqual([]);
    expect(policyDependents(c, a, ['nope'])).toEqual([]);
    expect(policyDependents(c, a, [])).toEqual([]);
  });
});

describe('withPolicyReview', () => {
  it('turns an allowed gate line for a dependent delivery into a review refusal and leaves others alone', () => {
    const c0 = twoPolicies();
    const c: Campaign = { ...c0, deliveries: c0.deliveries.map((d) => d.id === 'bts' ? { ...d, jira: { key: 'LIV-7' } } : d.id === 'bumper' ? { ...d, jira: { key: 'LIV-8' } } : d) };
    const a = analyzeCampaign(c);
    const now = '2026-12-21T12:00:00Z';
    const deps = policyDependents(c, a, new Map([['embargo-7', 'not-accessible' as const]]));
    const bts = releaseGate(c, 'LIV-7', { now, analysis: a });
    const flagged = withPolicyReview(bts, deps);
    expect(flagged.allow).toBe(false);
    expect(flagged.lines[0]).toMatchObject({ deliveryId: 'bts', blocks: true, clearance: 'Review required' });
    expect(flagged.message).toMatch(/policy source changed — review/);
    const bumper = releaseGate(c, 'LIV-8', { now, analysis: a });
    expect(withPolicyReview(bumper, deps)).toBe(bumper);
  });
});
