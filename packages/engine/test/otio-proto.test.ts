import { describe, expect, it } from 'vitest';
import { analyzeCampaign, DEFAULT_COSTS, importOtio, rat, type Campaign, type ChildRef } from '../src/index.ts';

const rt = (v: number, rate = 24) => ({ OTIO_SCHEMA: 'RationalTime.1', value: v, rate });
const tr = (s: number, d: number, rate = 24) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: rt(s, rate), duration: rt(d, rate) });
const clip = (name: string, extra: Record<string, unknown> = {}, url = `file:///${name}.mov`) => ({
  OTIO_SCHEMA: 'Clip.1',
  name,
  source_range: tr(0, 10),
  media_reference: { OTIO_SCHEMA: 'ExternalReference.1', target_url: url, available_range: tr(0, 1000) },
  ...extra,
});
const tl = (children: unknown[]) => JSON.stringify({ OTIO_SCHEMA: 'Timeline.1', name: 'T', tracks: { OTIO_SCHEMA: 'Stack.1', children: [{ OTIO_SCHEMA: 'Track.1', kind: 'Video', children }] } });

const campaignOf = (edits: Campaign['edits']): Campaign => ({
  schema: 'cutrecall.campaign/1', id: 'x', label: 'x', synthetic: true, zone: 'UTC',
  assets: [{ kind: 'asset', id: 'src', revision: 1, label: 's', rate: rat(24), available: { start: 0, end: 1000 }, identity: 'declared' }],
  edits,
  deliveries: [{ id: 'd', label: 'd', edit: { id: edits[0]!.id, revision: edits[0]!.revision }, publishAt: '2026-06-01T10:00:00Z', zone: 'UTC', region: 'GB', outlet: 'web' }],
  restrictions: [], alternates: [], manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS,
});

const POISON = ['constructor', 'toString', 'hasOwnProperty', '__proto__', 'valueOf', 'isPrototypeOf'];

describe('OTIO import resists prototype keys', () => {
  for (const name of POISON) {
    it(`a clip named "${name}" imports as unresolved with a plain confirmed map`, () => {
      const r = importOtio(tl([clip(name, {}, name)]), { editId: 'e', confirmed: {} });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.root.placements[0]!.child.kind).toBe('unresolved');
      expect(r.summary.unresolved).toBe(1);
      expect(r.warnings.some((w) => w.code === 'identity.unresolved')).toBe(true);
      expect(() => analyzeCampaign(campaignOf(r.edits))).not.toThrow();
    });
    it(`a target URL "${name}" is not looked up on the prototype`, () => {
      const r = importOtio(tl([clip('A', {}, name)]), { editId: 'e', confirmed: {} });
      expect(r.ok && r.root.placements[0]!.child.kind).toBe('unresolved');
    });
  }

  it('an own confirmed entry named like a prototype member still resolves', () => {
    const confirmed = JSON.parse('{"constructor":{"kind":"asset","id":"src","revision":1}}') as Record<string, ChildRef>;
    const r = importOtio(tl([clip('constructor')]), { editId: 'e', confirmed });
    expect(r.ok && r.root.placements[0]!.child).toEqual({ kind: 'asset', id: 'src', revision: 1 });
  });

  it('a malformed confirmed value is ignored rather than trusted', () => {
    const bad = { 'file:///A.mov': { kind: 'asset', id: 'src' } } as unknown as Record<string, ChildRef>;
    const r = importOtio(tl([clip('A')]), { editId: 'e', confirmed: bad });
    expect(r.ok && r.root.placements[0]!.child.kind).toBe('unresolved');
    const fn = { 'file:///A.mov': () => 1 } as unknown as Record<string, ChildRef>;
    const r2 = importOtio(tl([clip('A')]), { editId: 'e', confirmed: fn });
    expect(r2.ok && r2.root.placements[0]!.child.kind).toBe('unresolved');
  });

  it('a malformed resolver result is ignored', () => {
    const r = importOtio(tl([clip('A')]), { editId: 'e', resolve: () => ({ kind: 'bogus' }) as unknown as ChildRef });
    expect(r.ok && r.root.placements[0]!.child.kind).toBe('unresolved');
  });

  it('an active_media_reference_key that names a prototype member finds no reference', () => {
    for (const key of ['__proto__', 'constructor', 'toString']) {
      const c = { OTIO_SCHEMA: 'Clip.1', name: 'A', source_range: tr(0, 10), active_media_reference_key: key, media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: 'ExternalReference.1', target_url: 'file:///A.mov', available_range: tr(0, 1000) } } };
      const r = importOtio(tl([c]), { editId: 'e', confirmed: { 'file:///A.mov': { kind: 'asset', id: 'src', revision: 1 } } });
      expect(r.ok && r.root.placements[0]!.child.kind).toBe('unresolved');
    }
  });

  it('effect names that collide with prototype members are counted as plain keys', () => {
    const fx = (n: string) => ({ OTIO_SCHEMA: 'Effect.1', effect_name: n });
    const r = importOtio(tl([clip('A', { effects: [fx('constructor'), fx('constructor'), fx('__proto__'), fx('toString')] })]), { editId: 'e' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const e = r.summary.effects;
    expect(Object.getPrototypeOf(e)).toBe(Object.prototype);
    expect(Object.entries(e).sort()).toEqual([['__proto__', 1], ['constructor', 2], ['toString', 1]]);
    expect(JSON.parse(JSON.stringify(e))).toEqual(e);
  });
});
