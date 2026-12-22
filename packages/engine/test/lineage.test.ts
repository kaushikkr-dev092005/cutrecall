import { describe, expect, it } from 'vitest';
import { analyzeCampaign, CampaignIndex, editDigest, type ChildRef } from '../src/index.ts';
import { RENDER_SHA, camp, editOf, manifestFor, place, sha } from './synthetic.ts';

const art = (s: string): ChildRef => ({ kind: 'artifact', sha256: s });
const src: ChildRef = { kind: 'asset', id: 'src', revision: 1 };

/** Timeline `e@1` shows source; `f@1` re-imports a render of it as an artifact. */
function withReimport(manifestOverride: Parameters<typeof manifestFor>[1] = {}, loadE = true) {
  const e = editOf('e', 1, [place(0, 48, src)]);
  const f = editOf('f', 1, [place(0, 48, art(RENDER_SHA))]);
  const c = camp({
    edits: loadE ? [e, f] : [f],
    deliveries: [{ id: 'd', label: 'D', edit: { id: 'f', revision: 1 }, publishAt: '2026-06-01T10:00:00Z', zone: 'UTC', region: 'GB', outlet: 'web' }],
    manifests: [manifestFor(e, manifestOverride)],
  });
  return { c, e, f };
}

describe('graph lineage codes', () => {
  it('a re-imported render whose timeline digest changed is lineage-digest-mismatch', () => {
    const { c } = withReimport({ edit: { id: 'e', revision: 1, digest: sha('0') } });
    const r = new CampaignIndex(c).resolve(art(RENDER_SHA));
    expect(r.kind).toBe('missing');
    if (r.kind === 'missing') {
      expect(r.issue.code).toBe('lineage-digest-mismatch');
      expect(r.issue.subject).toBe('render-e');
    }
    const d = analyzeCampaign(c).deliveries[0]!;
    expect(d.status).toBe('review-required');
    expect(d.reviews.map((x) => x.issue.code)).toContain('lineage-digest-mismatch');
  });

  it('an unchanged timeline resolves through the artifact', () => {
    const { c, e } = withReimport();
    const r = new CampaignIndex(c).resolve(art(RENDER_SHA));
    expect(r.kind).toBe('edit');
    expect(editDigest(e)).toBe((r as { edit: typeof e }).edit && editDigest((r as { edit: typeof e }).edit));
  });

  it('a render of a timeline that is not loaded is lineage-edit-missing', () => {
    const { c } = withReimport({}, false);
    const r = new CampaignIndex(c).resolve(art(RENDER_SHA));
    expect(r.kind === 'missing' && r.issue.code).toBe('lineage-edit-missing');
    expect(analyzeCampaign(c).deliveries[0]!.reviews.map((x) => x.issue.code)).toContain('lineage-edit-missing');
  });

  it('an artifact with no manifest is lineage-missing', () => {
    const { c } = withReimport();
    const r = new CampaignIndex({ ...c, manifests: [] }).resolve(art(RENDER_SHA));
    expect(r.kind === 'missing' && r.issue.code).toBe('lineage-missing');
  });

  it('a composition cycle is reported once as lineage-cycle and stops the walk', () => {
    const a = editOf('a', 1, [place(0, 10, { kind: 'edit', id: 'b', revision: 1 })], 10);
    const b = editOf('b', 1, [place(0, 10, { kind: 'edit', id: 'a', revision: 1 })], 10);
    const c = camp({ edits: [a, b], deliveries: [{ id: 'd', label: 'D', edit: { id: 'a', revision: 1 }, publishAt: '2026-06-01T10:00:00Z', zone: 'UTC', region: 'GB', outlet: 'web' }] });
    const ix = new CampaignIndex(c);
    expect(ix.lineageIssues.filter((i) => i.code === 'lineage-cycle')).toHaveLength(1);
    expect(ix.isCyclic('a@1')).toBe(true);
    expect(ix.isCyclic('b@1')).toBe(true);
    const d = analyzeCampaign(c).deliveries[0]!;
    expect(d.status).toBe('review-required');
    expect(d.reviews.map((x) => x.issue.code)).toContain('lineage-cycle');
  });

  it('a self-referencing edit is a cycle', () => {
    const a = editOf('a', 1, [place(0, 10, { kind: 'edit', id: 'a', revision: 1 })], 10);
    const ix = new CampaignIndex(camp({ edits: [a] }));
    expect(ix.cycles).toEqual([['a@1', 'a@1']]);
  });

  it('an acyclic nested timeline has no lineage issues', () => {
    const inner = editOf('in', 1, [place(0, 10, src)], 10);
    const outer = editOf('out', 1, [place(0, 10, { kind: 'edit', id: 'in', revision: 1 })], 10);
    expect(new CampaignIndex(camp({ edits: [inner, outer] })).lineageIssues).toEqual([]);
  });
});
