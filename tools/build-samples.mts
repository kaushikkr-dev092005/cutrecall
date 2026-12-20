/**
 * Builds labeled sample bundles for the workbench from local fixtures.
 * Reads kit/fixtures/campaign.json and media. Never reads kit/fixtures/expected.json.
 * Requires FFmpeg (for media reports and viewing proxies). Output is committed so the app needs no tools.
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { mediaReport, sprite, sha256File, safeResolve } from './media-helper/media.mts';

const root = resolve(import.meta.dirname, '..');
const outDir = join(root, 'static', 'workbench', 'public', 'samples');
mkdirSync(outDir, { recursive: true });
const createdAt = '2026-12-15T09:00:00Z';

function buildRacing() {
  const fx = join(root, 'kit', 'fixtures');
  const meta = JSON.parse(readFileSync(join(fx, 'campaign.json'), 'utf8'));
  const mediaOut = join(outDir, 'racing');
  mkdirSync(mediaOut, { recursive: true });
  const assets = meta.media.map((m: any) => {
    const p = safeResolve(fx, m.path);
    if (sha256File(p) !== m.sha256) throw new Error(`hash mismatch ${m.path}`);
    sprite(p, join(mediaOut, `${m.id}.jpg`), m.frames);
    return { id: m.id, revision: m.revision, label: m.id === 'cam07' ? 'Camera 07 · livery reveal' : 'Alt 02 · clean alternate take', sha256: m.sha256, frames: m.frames, rate: meta.rate, preview: `racing/${m.id}.jpg` };
  });
  const timelines: any[] = [];
  const renders: any[] = [];
  for (const d of meta.deliveries)
    for (const v of ['v1', 'v2']) {
      const rec = d[v];
      if (!rec) continue;
      const tp = safeResolve(fx, rec.timeline);
      const text = readFileSync(tp, 'utf8');
      if (sha256File(tp) !== rec.timelineSha256) throw new Error(`timeline hash ${rec.timeline}`);
      timelines.push({ file: basename(rec.timeline), sha256: rec.timelineSha256, editId: d.id, revision: Number(v.slice(1)), label: `${d.name} ${v}`, text });
      const rp = safeResolve(fx, rec.render);
      if (sha256File(rp) !== rec.renderSha256) throw new Error(`render hash ${rec.render}`);
      sprite(rp, join(mediaOut, basename(rec.render).replace('.mp4', '.jpg')), rec.frames);
      renders.push({ file: basename(rec.render), sha256: rec.renderSha256, frames: rec.frames, timeline: basename(rec.timeline), preview: `racing/${basename(rec.render).replace('.mp4', '.jpg')}`, renderedBy: 'kit fixture pairing (synthetic)' });
    }
  const reports = [
    ...meta.media.map((m: any) => mediaReport(safeResolve(fx, m.path), createdAt, { regions: true })),
    ...meta.deliveries.flatMap((d: any) => ['v1', 'v2'].filter((v) => d[v]).map((v) => mediaReport(safeResolve(fx, d[v].render), createdAt))),
  ];
  const people = {
    producer: { name: 'Priya Nair', role: 'Post-production supervisor' },
    asha: { name: 'Asha Rao', role: 'Editor, launch film and short' },
    dev: { name: 'Dev Malhotra', role: 'Editor, sponsor bumper' },
    lena: { name: 'Lena Ortiz', role: 'Editor, behind the scenes' },
    sponsor: { name: 'Marco Bellini', role: 'Sponsor brand reviewer' },
  };
  const extra: Record<string, any> = {
    launch: { region: 'IN', outlet: 'youtube', editor: people.asha },
    short: { region: 'IN', outlet: 'instagram', editor: people.asha, latestPublishAt: '2026-12-20T18:30:00+05:30' },
    bumper: { region: 'IN', outlet: 'broadcast', editor: people.dev, latestPublishAt: '2026-12-20T18:30:00+05:30' },
    bts: { region: 'IN', outlet: 'youtube', editor: people.lena },
  };
  const p = meta.policy;
  // Teaser: authored independently (tools/make_teaser.py). Catalogued, joins only via a Jira link.
  const teaserDir = join(root, 'fixtures', 'racing-extra');
  if (existsSync(join(teaserDir, 'teaser-v1.otio'))) {
    const tp = join(teaserDir, 'teaser-v1.otio');
    timelines.push({ file: 'teaser-v1.otio', sha256: sha256File(tp), editId: 'teaser', revision: 1, label: 'Teaser v1', text: readFileSync(tp, 'utf8') });
    const rp = join(teaserDir, 'teaser-v1.mp4');
    sprite(rp, join(mediaOut, 'teaser-v1.jpg'), 84);
    renders.push({ file: 'teaser-v1.mp4', sha256: sha256File(rp), frames: 84, timeline: 'teaser-v1.otio', preview: 'racing/teaser-v1.jpg', renderedBy: 'tools/make_teaser.py (synthetic)' });
    reports.push(mediaReport(rp, createdAt));
  }
  const bundle = {
    schema: 'cutrecall.sample/1',
    id: 'sample-livery-reveal',
    label: 'Sample · Race-car livery reveal',
    synthetic: true,
    provenance: 'Synthetic calibration media and OTIO timelines from the CutRecall agent kit (kit/fixtures). Labels and people are fictional.',
    zone: meta.timeZone,
    createdAt,
    assets,
    timelines,
    deliveries: meta.deliveries.map((d: any) => ({
      id: d.id,
      label: d.name,
      timeline: basename(d.v1.timeline),
      publishAt: d.publishAt,
      owner: people.producer,
      render: basename(d.v1.render),
      approvedBy: people.sponsor,
      ...extra[d.id],
    })),
    renders,
    pendingDeliveries: existsSync(join(teaserDir, 'teaser-v1.otio'))
      ? [{ id: 'teaser', label: 'Teaser', timeline: 'teaser-v1.otio', publishAt: '2026-12-20T17:40:00+05:30', owner: people.producer, editor: { name: 'Ravi Iyer', role: 'Editor, teaser' }, render: 'teaser-v1.mp4', region: 'IN', outlet: 'x' }]
      : [],
    restrictions: [
      {
        id: p.id,
        revision: p.revision,
        label: 'Livery reveal embargo',
        asset: { id: p.assetId, revision: p.assetRevision },
        span: { start: p.source[0], end: p.source[1] },
        before: p.restrictedBefore,
        reason: 'The new livery may not appear in public before the sponsor reveal (sample policy).',
        authority: 'Sponsor brand team (fictional)',
        evidence: { kind: 'sample', ref: 'kit/fixtures/campaign.json#policy', revision: String(p.revision) },
        confirmedBy: 'Priya Nair',
      },
    ],
    alternates: [{ for: { id: 'cam07', revision: 1 }, asset: { id: 'alt02', revision: 1 }, note: 'clean alternate take of equal duration, no livery visible', approvedBy: 'Marco Bellini' }],
    costModel: Object.fromEntries(
      meta.repairOptions.map((o: any) => [o.id === 'shared' ? 'sharedEdit' : o.id === 'bumper-slip' ? 'slip' : 'substitute', o.cost]),
    ),
    mediaReports: reports,
    availableImports: timelines.filter((t) => t.revision === 2).map((t) => t.file),
    notes: ['Calibration clips share one 384×216 raster for exact comparison.', 'Frame numbers are zero-based at 24 fps.'],
  };
  writeFileSync(join(outDir, 'racing.json'), JSON.stringify(bundle));
  console.log(`racing.json: ${timelines.length} timelines, ${renders.length} renders, ${reports.length} media reports`);
}

function buildDocumentary() {
  const dir = join(root, 'fixtures', 'documentary');
  const manifestPath = join(dir, 'project.json');
  if (!existsSync(manifestPath)) {
    console.log('documentary: fixtures/documentary/project.json not found, skipped (run tools/make-documentary.py)');
    return;
  }
  const proj = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const mediaOut = join(outDir, 'documentary');
  mkdirSync(mediaOut, { recursive: true });
  const assets = proj.assets.map((a: any) => {
    const pth = safeResolve(dir, a.path);
    sprite(pth, join(mediaOut, `${a.id}.jpg`), a.frames);
    return { id: a.id, revision: a.revision, label: a.label, sha256: sha256File(pth), frames: a.frames, rate: a.rate, preview: `documentary/${a.id}.jpg` };
  });
  const timelines = proj.timelines.map((t: any) => {
    const pth = safeResolve(dir, t.path);
    return { file: basename(t.path), sha256: sha256File(pth), editId: t.editId, revision: t.revision, label: t.label, text: readFileSync(pth, 'utf8') };
  });
  const renders = proj.renders.map((r: any) => {
    const pth = safeResolve(dir, r.path);
    sprite(pth, join(mediaOut, basename(r.path).replace('.mp4', '.jpg')), r.frames);
    return { file: basename(r.path), sha256: sha256File(pth), frames: r.frames, timeline: basename(r.timeline), parents: r.parents ?? [], preview: `documentary/${basename(r.path).replace('.mp4', '.jpg')}`, renderedBy: r.renderedBy };
  });
  const reports = [...proj.assets.map((a: any) => mediaReport(safeResolve(dir, a.path), createdAt, { regions: true })), ...proj.renders.map((r: any) => mediaReport(safeResolve(dir, r.path), createdAt))];
  const bundle = { ...proj.bundle, schema: 'cutrecall.sample/1', createdAt, assets, timelines, renders, mediaReports: reports };
  writeFileSync(join(outDir, 'documentary.json'), JSON.stringify(bundle));
  console.log(`documentary.json: ${timelines.length} timelines, ${renders.length} renders, ${reports.length} media reports`);
}

buildRacing();
buildDocumentary();
