import { describe, expect, it } from 'vitest';
import { CampaignIndex, decodedSourceSpans, verifyRender } from '../src/index.ts';
import { RENDER_SHA, camp, manifestFor, renderReport, sha, srcHash, srcReport } from './synthetic.ts';

const bound = (c = camp(), fileName?: string) => ({ ...c.deliveries[0]!, render: { artifactSha256: RENDER_SHA, ...(fileName ? { fileName } : {}), attachedAt: '2026-06-01T01:00:00Z', attachedBy: 'ed' } });
const verify = (c: ReturnType<typeof camp>, d = c.deliveries[0]!) => verifyRender(new CampaignIndex(c), d);
const expected48 = Array.from({ length: 48 }, (_, i) => srcHash(i));

describe('verifyRender states', () => {
  it('missing: nothing attached', () => {
    const r = verify(camp());
    expect(r).toMatchObject({ state: 'missing', ok: false, label: 'No render attached' });
  });

  it('unmatched: a file no manifest describes', () => {
    const c = camp();
    const r = verify(c, bound(c, 'x.mov'));
    expect(r).toMatchObject({ state: 'unmatched', ok: false });
    expect(r.evidence[0]).toContain('x.mov');
  });

  it('unmatched: the manifest names a timeline that is not loaded for this delivery', () => {
    const c = camp();
    const c2 = camp({ manifests: [manifestFor(c.edits[0]!)], deliveries: [{ ...bound(c), edit: { id: 'nope', revision: 1 } }] });
    expect(verify(c2, c2.deliveries[0]!)).toMatchObject({ state: 'unmatched', ok: false });
  });

  it('stale: the manifest digest no longer matches the timeline', () => {
    const c = camp();
    const m = manifestFor(c.edits[0]!, { edit: { id: 'e', revision: 1, digest: sha('0') } });
    const c2 = camp({ manifests: [m], deliveries: [bound(c)] });
    const r = verify(c2, c2.deliveries[0]!);
    expect(r).toMatchObject({ state: 'stale', ok: false, label: 'Stale export' });
    expect(r.evidence.join(' ')).toMatch(/current timeline digest/);
  });

  it('stale: the manifest is for an older revision of the timeline', () => {
    const c = camp();
    const m = manifestFor(c.edits[0]!, { edit: { id: 'e', revision: 0, digest: sha('0') } });
    const c2 = camp({ manifests: [m], deliveries: [bound(c)] });
    expect(verify(c2, c2.deliveries[0]!).state).toBe('stale');
  });

  it('hash-bound: byte-identical to a known render, no decoded report', () => {
    const c = camp();
    const c2 = camp({ manifests: [manifestFor(c.edits[0]!)], deliveries: [bound(c)] });
    const r = verify(c2, c2.deliveries[0]!);
    expect(r).toMatchObject({ state: 'hash-bound', ok: true });
    expect(r.message).toMatch(/Pixels were not decoded/);
  });

  it('hash-bound: a decoded report exists but the source frames were never reported', () => {
    const c = camp();
    const c2 = camp({ manifests: [manifestFor(c.edits[0]!)], deliveries: [bound(c)], mediaReports: [renderReport(expected48)] });
    expect(verify(c2, c2.deliveries[0]!)).toMatchObject({ state: 'hash-bound', ok: true });
    expect(verify(c2, c2.deliveries[0]!).message).toMatch(/Source frame reports are missing/);
  });

  it('decoded-match: every decoded frame equals the predicted frame', () => {
    const c = camp();
    const c2 = camp({ manifests: [manifestFor(c.edits[0]!)], deliveries: [bound(c)], mediaReports: [srcReport(), renderReport(expected48)] });
    const r = verify(c2, c2.deliveries[0]!);
    expect(r).toMatchObject({ state: 'decoded-match', ok: true, framesCompared: 48, label: 'Exact decoded match' });
    expect(r.mismatches).toBeUndefined();
  });

  it('decoded-mismatch: reports each differing frame and where the pixels came from', () => {
    const c = camp();
    const actual = [...expected48];
    actual[5] = srcHash(30); // source frame 30 where frame 5 was expected
    actual[6] = 'z'.repeat(16); // unknown pixels
    const c2 = camp({ manifests: [manifestFor(c.edits[0]!)], deliveries: [bound(c)], mediaReports: [srcReport(), renderReport(actual)] });
    const r = verify(c2, c2.deliveries[0]!);
    expect(r).toMatchObject({ state: 'decoded-mismatch', ok: false, framesCompared: 48 });
    expect(r.mismatches).toEqual([
      { frame: 5, expected: srcHash(5), actual: srcHash(30), actualSource: 'src@1#30' },
      { frame: 6, expected: srcHash(6), actual: 'z'.repeat(16) },
    ]);
  });

  it('decoded-mismatch: a render that is too short counts the missing frames', () => {
    const c = camp();
    const c2 = camp({ manifests: [manifestFor(c.edits[0]!)], deliveries: [bound(c)], mediaReports: [srcReport(), renderReport(expected48.slice(0, 46))] });
    const r = verify(c2, c2.deliveries[0]!);
    expect(r.state).toBe('decoded-mismatch');
    expect(r.mismatches!.map((m) => [m.frame, m.actual])).toEqual([[46, 'none'], [47, 'none']]);
  });

  it('caps the reported mismatches at 20', () => {
    const c = camp();
    const c2 = camp({ manifests: [manifestFor(c.edits[0]!)], deliveries: [bound(c)], mediaReports: [srcReport(), renderReport(Array.from({ length: 48 }, () => 'y'.repeat(16)))] });
    expect(verify(c2, c2.deliveries[0]!).mismatches).toHaveLength(20);
  });

  it('decodedSourceSpans traces decoded frames back to camera frames', () => {
    const c = camp({ mediaReports: [srcReport(), renderReport(['z'.repeat(16), srcHash(12), srcHash(13)])] });
    expect(decodedSourceSpans(new CampaignIndex(c), RENDER_SHA)).toEqual([{ frame: 1, source: 'src@1#12' }, { frame: 2, source: 'src@1#13' }]);
    expect(decodedSourceSpans(new CampaignIndex(c), sha('9'))).toEqual([]);
  });
});
