/**
 * Round trip of transitions that meet a gap (a fade to or from black). The handle frames such a
 * transition adds are "uncertain" placements that force review, so an export that drops them
 * would turn a blended frame into a clean one on re-import.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_COSTS, exportOtio, importOtio, dhashPixels, matchStill, proposeFromStill, type Campaign, type EditRevision } from '../src/index.ts';

const rt = (value: number) => ({ OTIO_SCHEMA: 'RationalTime.1', rate: 24, value });
const tr = (start: number, duration: number) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: rt(start), duration: rt(duration) });
const clip = (name: string, start: number, duration: number) => ({
  OTIO_SCHEMA: 'Clip.2',
  name,
  source_range: tr(start, duration),
  metadata: { cutrecall: { occurrenceId: name } },
  media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: 'ExternalReference.1', target_url: `file:///${name}.mov`, available_range: tr(0, 500), metadata: { cutrecall: { assetId: 'cam', revision: 1 } } } },
  active_media_reference_key: 'DEFAULT_MEDIA',
});
const transition = (inOffset: number, outOffset: number) => ({ OTIO_SCHEMA: 'Transition.1', transition_type: 'SMPTE_Dissolve', in_offset: rt(inOffset), out_offset: rt(outOffset) });
const gap = (duration: number) => ({ OTIO_SCHEMA: 'Gap.1', source_range: tr(0, duration) });
const timeline = (children: object[]) => JSON.stringify({ OTIO_SCHEMA: 'Timeline.1', name: 'fades', tracks: { OTIO_SCHEMA: 'Stack.1', children: [{ OTIO_SCHEMA: 'Track.1', kind: 'Video', name: 'V1', children }] } });

function campaignOf(edits: readonly EditRevision[]): Campaign {
  return {
    schema: 'cutrecall.campaign/1', id: 'fades', label: 'Fades', synthetic: true, zone: 'UTC',
    assets: [{ kind: 'asset', id: 'cam', revision: 1, label: 'Camera', rate: { num: 24, den: 1 }, available: { start: 0, end: 500 }, identity: 'declared' }],
    edits, deliveries: [], restrictions: [], alternates: [], manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS,
  };
}

const shape = (e: EditRevision) => e.placements.map((p) => ({ id: p.occurrenceId, span: p.parentSpan, mapping: p.mapping, certainty: p.certainty })).sort((a, b) => a.id.localeCompare(b.id));

describe('exporting transitions next to a gap', () => {
  // A (10 frames), fade out over 3 frames into a 10-frame gap, fade in over 2 frames, B (10 frames).
  const source = timeline([clip('A', 100, 10), transition(0, 3), gap(10), transition(2, 0), clip('B', 200, 10)]);

  it('the import creates one uncertain handle on each side of the gap', () => {
    const first = importOtio(source, { editId: 'fades', revision: 1 });
    if (!first.ok) throw new Error(first.errors[0]!.message);
    expect(shape(first.root).filter((p) => p.certainty === 'uncertain').map((p) => [p.id, p.span])).toEqual([
      ['A+tail', { start: 10, end: 13 }],
      ['B+head', { start: 18, end: 20 }],
    ]);
  });

  it('a fade to black and a fade from black survive export and re-import', () => {
    const first = importOtio(source, { editId: 'fades', revision: 1 });
    if (!first.ok) throw new Error(first.errors[0]!.message);
    const out = exportOtio(campaignOf(first.edits), 'fades@1');
    expect(out.warnings).toEqual([]);
    const second = importOtio(out.text, { editId: 'fades', revision: 1 });
    if (!second.ok) throw new Error(second.errors[0]!.message);
    expect(shape(second.root)).toEqual(shape(first.root));
    expect(second.root.duration).toBe(first.root.duration);
  });

  it('a fade out at the very end of a track is still exported once', () => {
    const tailOnly = timeline([clip('A', 100, 10), transition(0, 3), gap(6)]);
    const first = importOtio(tailOnly, { editId: 'fades', revision: 1 });
    if (!first.ok) throw new Error(first.errors[0]!.message);
    const out = exportOtio(campaignOf(first.edits), 'fades@1');
    const second = importOtio(out.text, { editId: 'fades', revision: 1 });
    if (!second.ok) throw new Error(second.errors[0]!.message);
    expect(shape(second.root)).toEqual(shape(first.root));
    expect(JSON.parse(out.text).tracks.children[0].children.filter((x: { OTIO_SCHEMA: string }) => x.OTIO_SCHEMA === 'Transition.1')).toHaveLength(1);
  });
});

describe('still matching input checks', () => {
  const pixels = (w: number, h: number) => Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 37) % 251);

  it('refuses a pixel buffer that is shorter than the stated image', () => {
    expect(() => dhashPixels(pixels(16, 16), 32, 32)).toThrow(RangeError);
    expect(() => dhashPixels(pixels(16, 16), 16.5, 16)).toThrow(RangeError);
    expect(dhashPixels(pixels(16, 16), 16, 16)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('refuses to propose a span around a frame that is not in the source', () => {
    const report = { schema: 'cutrecall.mediareport/1' as const, sha256: 'a'.repeat(64), fileName: 'cam.mov', frames: 3, width: 16, height: 16, decodeContract: 'test', tool: 'test', generatedAt: 't', frameHashes: ['1', '2', '3'], dhash: ['00ff00ff00ff00ff', '00ff00ff00ff00fe', 'ff00ff00ff00ff00'] };
    const c: Campaign = { ...campaignOf([]), assets: [{ kind: 'asset', id: 'cam', revision: 1, label: 'Camera', rate: { num: 24, den: 1 }, available: { start: 0, end: 3 }, sha256: 'a'.repeat(64), identity: 'verified-hash' }], mediaReports: [report] };
    expect(matchStill(c, '00ff00ff00ff00ff').matches[0]).toMatchObject({ via: 'source', frame: 0, distance: 0 });
    expect(proposeFromStill(c, '00ff00ff00ff00ff', { asset: 'cam@1', frame: 0 }).span).toEqual({ start: 0, end: 2 });
    expect(() => proposeFromStill(c, '00ff00ff00ff00ff', { asset: 'cam@1', frame: 7 })).toThrow(RangeError);
    expect(() => proposeFromStill(c, '00ff00ff00ff00ff', { asset: 'cam@1', frame: -1 })).toThrow(RangeError);
  });
});

describe('exporting a fade out on an upper track', () => {
  it('keeps the handle when the track ends with the fade', () => {
    const doc = JSON.stringify({
      OTIO_SCHEMA: 'Timeline.1', name: 'layers',
      tracks: { OTIO_SCHEMA: 'Stack.1', children: [
        { OTIO_SCHEMA: 'Track.1', kind: 'Video', name: 'V1', children: [clip('base', 0, 40)] },
        { OTIO_SCHEMA: 'Track.1', kind: 'Video', name: 'V2', children: [gap(5), clip('title', 300, 10), transition(0, 4), gap(4)] },
      ] },
    });
    const first = importOtio(doc, { editId: 'layers', revision: 1 });
    if (!first.ok) throw new Error(first.errors[0]!.message);
    expect(shape(first.root).some((p) => p.id === 'title+tail' && p.certainty === 'uncertain')).toBe(true);
    const out = exportOtio(campaignOf(first.edits), 'layers@1');
    const second = importOtio(out.text, { editId: 'layers', revision: 1 });
    if (!second.ok) throw new Error(second.errors[0]!.message);
    expect(shape(second.root)).toEqual(shape(first.root));
    expect(second.root.duration).toBe(first.root.duration);
  });
});
