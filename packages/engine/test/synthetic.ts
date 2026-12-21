/** Small hand-built campaigns for focused unit tests. */
import { DEFAULT_COSTS, editDigest, rat, type Campaign, type ChildRef, type Delivery, type EditRevision, type MediaReport, type Placement, type ProvenanceManifest, type Restriction } from '../src/index.ts';

export const sha = (ch: string): string => ch.repeat(64);
export const SRC_SHA = sha('a');
export const RENDER_SHA = sha('b');

export const place = (start: number, end: number, child: ChildRef, o: Partial<Placement> = {}): Placement => ({
  occurrenceId: `o${start}`,
  label: 'clip',
  child,
  parentSpan: { start, end },
  mapping: { kind: 'linear', s0: rat(0), r: rat(1) },
  track: { index: 0, name: 'V1', kind: 'video' },
  enabled: true,
  certainty: 'exact',
  ...o,
});

export const editOf = (id: string, revision: number, placements: Placement[], duration = 48): EditRevision => ({
  id, revision, label: id, rate: rat(24), duration, placements, warnings: [], sourceDigest: `${id}@${revision}`, origin: 'cutrecall-json',
});

export const delivery = (o: Partial<Delivery> = {}): Delivery => ({
  id: 'd', label: 'Delivery', edit: { id: 'e', revision: 1 }, publishAt: '2026-06-01T10:00:00Z', zone: 'UTC', region: 'GB', outlet: 'web', ...o,
});

export const restriction = (o: Partial<Restriction> = {}): Restriction => ({
  id: 'r', revision: 1, label: 'Restriction', asset: { id: 'src', revision: 1 }, span: { start: 10, end: 20 }, before: '2026-06-01T12:00:00Z', reason: 'test', authority: 'test', ...o,
});

/** Frame hash i of the source is `s000i`, padded to 16 characters. */
export const srcHash = (i: number): string => `s${String(i).padStart(15, '0')}`;

export const srcReport = (): MediaReport => ({
  schema: 'cutrecall.mediareport/1', sha256: SRC_SHA, fileName: 'src.mov', frames: 100, width: 16, height: 9, decodeContract: 'test', tool: 'test', generatedAt: '2026-06-01T00:00:00Z',
  frameHashes: Array.from({ length: 100 }, (_, i) => srcHash(i)),
});

export const renderReport = (frameHashes: string[]): MediaReport => ({ ...srcReport(), sha256: RENDER_SHA, fileName: 'render.mov', frames: frameHashes.length, frameHashes });

export const manifestFor = (e: EditRevision, o: Partial<ProvenanceManifest> = {}): ProvenanceManifest => ({
  schema: 'cutrecall.provenance/1', artifactId: `render-${e.id}`, sha256: RENDER_SHA, frames: e.duration, rate: e.rate,
  edit: { id: e.id, revision: e.revision, digest: editDigest(e) }, renderedAt: '2026-06-01T00:00:00Z', renderedBy: 'test', parents: [], sources: [{ id: 'src', revision: 1 }], ...o,
});

/** One source, one 48-frame timeline `e@1` showing source frames 0-47, one delivery, one restriction on source frames 10-19. */
export function camp(o: Partial<Campaign> = {}): Campaign {
  const e = editOf('e', 1, [place(0, 48, { kind: 'asset', id: 'src', revision: 1 })]);
  return {
    schema: 'cutrecall.campaign/1', id: 'c', label: 'c', synthetic: true, zone: 'UTC',
    assets: [{ kind: 'asset', id: 'src', revision: 1, label: 'src', rate: rat(24), available: { start: 0, end: 1000 }, sha256: SRC_SHA, identity: 'verified-hash' }],
    edits: [e], deliveries: [delivery()], restrictions: [restriction()], alternates: [], manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS, ...o,
  };
}
