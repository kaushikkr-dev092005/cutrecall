/**
 * Independent-editor validation study on real footage (R05 in docs/IMPLEMENTATION.md).
 *
 *   node tools/validation-study.mts build   <spec.json> <workdir>
 *   node tools/validation-study.mts compare <workdir> <labels.json>[,<more.json>] [result.md]
 *
 * `build` cuts lossless derived deliveries from one owned source clip, writes their OTIO timelines,
 * runs the engine and two engine-independent checks (decoded pixels and a perceptual crop search), and
 * writes a labelling kit: a local HTML page that shows a person every frame of every delivery, numbered,
 * and records what they mark and how long it took. The kit names the cuts neutrally and holds no answers.
 * The engine's answers are written to `sealed/`, which the labeller must not open first.
 * `compare` sets the person's labels beside the engine and the pixel trace.
 *
 * Footage stays in the work directory. Nothing here uploads or publishes anything. Requires FFmpeg.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { ffmpegPath, mediaReport, sha256File, type MediaReportOut } from './media-helper/media.mts';
import { alignSequences, analyzeCampaign, attachRender, inclusiveLabel, loadSample, setDeliveryEdit, type Campaign, type SampleBundle } from '../packages/engine/src/index.ts';

interface Segment { from: string; start: number; end: number }
interface CutSpec { id: string; label: string; publishAt: string; segments: Segment[] }
interface Spec {
  id: string;
  label: string;
  owner: string;
  permission: string;
  source: { file: string; id: string; label: string };
  rate: [number, number];
  zone: string;
  restriction: { id: string; label: string; start: number; end: number; reason: string; authority: string; before: string };
  cuts: CutSpec[];
  /** The same cut with one segment swapped for clean frames: its old render must be refused as stale. */
  stale: { cut: string; segment: number; start: number; end: number };
  crops: { cut: string; variants: { name: string; filter: string }[] };
  seed: number;
}
type Span = { start: number; end: number };

const [mode, a1, a2, a3] = process.argv.slice(2);
const die = (m: string): never => { console.error(m); process.exit(2); };

function ff(args: string[], what: string): void {
  const r = spawnSync(ffmpegPath(), ['-loglevel', 'error', '-y', '-nostdin', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr}`);
}
const LOSSLESS = ['-an', '-c:v', 'libx264', '-qp', '0', '-g', '1', '-pix_fmt', 'yuv420p', '-fps_mode', 'cfr'];
const spansOf = (frames: readonly number[]): Span[] => {
  const out: Span[] = [];
  for (const f of [...frames].sort((x, y) => x - y)) {
    const last = out[out.length - 1];
    if (last && f === last.end) last.end = f + 1;
    else if (!last || f > last.end) out.push({ start: f, end: f + 1 });
  }
  return out;
};
const label = (s: readonly Span[]) => (s.length ? s.map(inclusiveLabel).join(', ') : 'none');
const sameSpans = (x: readonly Span[], y: readonly Span[]) => JSON.stringify(x) === JSON.stringify(y);
/** Small deterministic shuffle so the kit order does not follow the spec order. */
function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let s = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const RT = (value: number, rate: number) => ({ OTIO_SCHEMA: 'RationalTime.1', rate, value });
const TR = (start: number, duration: number, rate: number) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: RT(start, rate), duration: RT(duration, rate) });

function build(specPath: string, workdir: string): void {
  const spec = JSON.parse(readFileSync(specPath, 'utf8')) as Spec;
  const dirs = Object.fromEntries(['media', 'renders', 'timelines', 'kit', 'sealed', 'crops'].map((d) => [d, join(workdir, d)])) as Record<string, string>;
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  const fps = spec.rate[0] / spec.rate[1];
  const createdAt = new Date().toISOString();

  // 1. A lossless, constant-rate copy of the owned clip is the "camera original" of this study.
  const sourceFile = join(dirs['media']!, `${spec.source.id}.mp4`);
  ff(['-i', resolve(spec.source.file), '-r', `${spec.rate[0]}/${spec.rate[1]}`, ...LOSSLESS, sourceFile], 'Source copy');
  const sourceReport = mediaReport(sourceFile, createdAt, { regions: true });
  if (spec.restriction.end > sourceReport.frames) die(`The restriction ends at ${spec.restriction.end} but the source has ${sourceReport.frames} frames.`);

  // 2. Timelines and lossless renders, in dependency order (a cut may be made from another cut's render).
  const files = new Map<string, { path: string; sha: string; frames: number }>([['source', { path: sourceFile, sha: sourceReport.sha256, frames: sourceReport.frames }]]);
  const reports: MediaReportOut[] = [sourceReport];
  const timelines: SampleBundle['timelines'][number][] = [];
  const renders: SampleBundle['renders'][number][] = [];
  const otio = (name: string, segments: readonly Segment[]): string => JSON.stringify({
    OTIO_SCHEMA: 'Timeline.1', name, global_start_time: RT(0, fps),
    tracks: { OTIO_SCHEMA: 'Stack.1', name: 'tracks', children: [{ OTIO_SCHEMA: 'Track.1', name: 'V1', kind: 'Video', children: segments.map((s, i) => {
      const f = files.get(s.from) ?? die(`Segment source ${s.from} is not built yet; order the cuts so parents come first.`);
      return {
        OTIO_SCHEMA: 'Clip.2', name: `${s.from} ${s.start}-${s.end - 1} (${i + 1})`, source_range: TR(s.start, s.end - s.start, fps),
        media_references: { DEFAULT_MEDIA: { OTIO_SCHEMA: 'ExternalReference.1', target_url: basename(f.path), available_range: TR(0, f.frames, fps), metadata: { sha256: f.sha } } },
        active_media_reference_key: 'DEFAULT_MEDIA',
      };
    }) }] },
  }, null, 1);
  const render = (out: string, segments: readonly Segment[]): void => {
    const inputs = segments.flatMap((s) => ['-i', files.get(s.from)!.path]);
    const graph = segments.map((s, i) => `[${i}:v]trim=start_frame=${s.start}:end_frame=${s.end},setpts=PTS-STARTPTS[v${i}]`).join(';') + `;${segments.map((_, i) => `[v${i}]`).join('')}concat=n=${segments.length}:v=1:a=0[out]`;
    ff([...inputs, '-filter_complex', graph, '-map', '[out]', '-r', `${spec.rate[0]}/${spec.rate[1]}`, ...LOSSLESS, out], `Render ${basename(out)}`);
  };
  const make = (cutId: string, revision: number, name: string, segments: readonly Segment[], register: boolean): void => {
    const tFile = `${cutId}-v${revision}.otio`, rFile = `${cutId}-v${revision}.mp4`;
    const text = otio(name, segments);
    writeFileSync(join(dirs['timelines']!, tFile), text);
    const rPath = join(dirs['renders']!, rFile);
    render(rPath, segments);
    const report = mediaReport(rPath, createdAt);
    reports.push(report);
    timelines.push({ file: tFile, sha256: sha256File(join(dirs['timelines']!, tFile)), editId: cutId, revision, label: `${name} v${revision}`, text });
    const parents = [...new Set(segments.map((s) => s.from).filter((f) => f !== 'source'))].map((f) => `${f}-v1.mp4`);
    renders.push({ file: rFile, sha256: report.sha256, frames: report.frames, timeline: tFile, ...(parents.length ? { parents } : {}), renderedBy: 'tools/validation-study.mts (FFmpeg, lossless)' });
    if (register) files.set(cutId, { path: rPath, sha: report.sha256, frames: report.frames });
  };
  for (const cut of spec.cuts) make(cut.id, 1, cut.label, cut.segments, true);
  const staleCut = spec.cuts.find((c) => c.id === spec.stale.cut) ?? die(`Unknown stale cut ${spec.stale.cut}`);
  const fixed = staleCut.segments.map((s, i) => (i === spec.stale.segment ? { from: 'source', start: spec.stale.start, end: spec.stale.end } : s));
  make(staleCut.id, 2, staleCut.label, fixed, false);

  // 3. The campaign, exactly as a sample bundle the workbench could load.
  const bundle: SampleBundle = {
    schema: 'cutrecall.sample/1', id: spec.id, label: spec.label, synthetic: false,
    provenance: `Real footage owned by ${spec.owner}. Cuts, timelines and lossless renders made by tools/validation-study.mts.`,
    zone: spec.zone, createdAt,
    assets: [{ id: spec.source.id, revision: 1, label: spec.source.label, sha256: sourceReport.sha256, frames: sourceReport.frames, rate: spec.rate }],
    timelines,
    deliveries: spec.cuts.map((c) => ({ id: c.id, label: c.label, timeline: `${c.id}-v1.otio`, publishAt: c.publishAt, region: 'IN', outlet: 'youtube', render: `${c.id}-v1.mp4` })),
    renders,
    restrictions: [{ id: spec.restriction.id, revision: 1, label: spec.restriction.label, asset: { id: spec.source.id, revision: 1 }, span: { start: spec.restriction.start, end: spec.restriction.end }, before: spec.restriction.before, reason: spec.restriction.reason, authority: spec.restriction.authority }],
    alternates: [], mediaReports: reports, availableImports: [`${staleCut.id}-v2.otio`],
  };
  writeFileSync(join(dirs['sealed']!, 'study-bundle.json'), JSON.stringify(bundle));
  const { campaign } = loadSample(bundle);

  // 4. Engine answer, and the decoded-pixel trace that uses no timeline at all.
  const analysis = analyzeCampaign(campaign);
  const restrictedHashes = new Set(sourceReport.frameHashes.slice(spec.restriction.start, spec.restriction.end));
  const reportBySha = new Map(reports.map((r) => [r.sha256, r]));
  const cuts = spec.cuts.map((c) => {
    const d = analysis.deliveries.find((x) => x.delivery.id === c.id)!;
    const r = reportBySha.get(files.get(c.id)!.sha)!;
    const pixels = spansOf(r.frameHashes.flatMap((h, i) => (restrictedHashes.has(h) ? [i] : [])));
    return { id: c.id, label: c.label, frames: r.frames, status: d.status, statusLabel: d.label, engine: [...d.affectedSpans], pixels, engineEqualsPixels: sameSpans(d.affectedSpans, pixels), verification: d.verification.state, framesCompared: d.verification.framesCompared ?? null };
  });

  // 5. Stale file: the corrected timeline with the old movie, then with the new one.
  const v2 = renders.find((r) => r.file === `${staleCut.id}-v2.mp4`)!;
  const corrected = setDeliveryEdit(campaign, staleCut.id, { id: staleCut.id, revision: 2 });
  const verdict = (c: Campaign) => {
    const d = analyzeCampaign(c).deliveries.find((x) => x.delivery.id === staleCut.id)!;
    return { status: d.status, verification: d.verification.state, label: d.verification.label, message: d.verification.message, affected: [...d.affectedSpans] };
  };
  const stale = { cut: staleCut.id, correctedTimelineWithOldRender: verdict(corrected), correctedTimelineWithNewRender: verdict(attachRender(corrected, staleCut.id, v2.sha256, v2.file, 'validation-study', createdAt)) };

  // 6. Perceptual search on cropped, lossy copies of one cut (tested separately from the frame-exact trace).
  const cropCut = cuts.find((c) => c.id === spec.crops.cut) ?? die(`Unknown crop cut ${spec.crops.cut}`);
  const truth = new Set<number>(cropCut.pixels.flatMap((s) => Array.from({ length: s.end - s.start }, (_, i) => s.start + i)));
  const query = sourceReport.dhash.slice(spec.restriction.start, spec.restriction.end).map((h, i) => [h, ...(sourceReport.regionDhash?.[spec.restriction.start + i] ?? [])]);
  const crops = spec.crops.variants.map((v) => {
    const out = join(dirs['crops']!, `${cropCut.id}-${v.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.mp4`);
    ff(['-i', files.get(cropCut.id)!.path, '-vf', v.filter, '-an', '-c:v', 'libx264', '-crf', '28', '-pix_fmt', 'yuv420p', out], `Crop ${v.name}`);
    const target = mediaReport(out, createdAt).dhash;
    const found = new Set<number>();
    for (const run of alignSequences(query, target).runs) if (run.confidence === 'aligned') for (let f = run.target.start; f < run.target.end; f++) found.add(f);
    const tp = [...found].filter((f) => truth.has(f)).length;
    return { variant: v.name, filter: v.filter, truthFrames: truth.size, foundFrames: found.size, truePositives: tp, falsePositives: found.size - tp, falseNegatives: truth.size - tp };
  });

  // 7. Kit: neutral names, shuffled order, every frame as a numbered thumbnail. No answers.
  const order = shuffled(spec.cuts, spec.seed).map((c, i) => ({ kit: `Cut ${i + 1}`, id: c.id, frames: files.get(c.id)!.frames }));
  const thumbs = (video: string, dir: string, select?: string) => {
    mkdirSync(dir, { recursive: true });
    ff(['-i', video, '-vf', `${select ? select + ',' : ''}scale=150:-2:flags=area`, '-fps_mode', 'passthrough', '-q:v', '6', '-start_number', '0', join(dir, '%04d.jpg')], `Thumbnails ${basename(video)}`);
  };
  thumbs(sourceFile, join(dirs['kit']!, 'restricted'), `select='between(n,${spec.restriction.start},${spec.restriction.end - 1})'`);
  order.forEach((c, i) => thumbs(files.get(c.id)!.path, join(dirs['kit']!, `cut${i + 1}`)));
  writeFileSync(join(dirs['kit']!, 'index.html'), kitPage(spec, order.map((c) => ({ kit: c.kit, frames: c.frames })), fps));
  writeFileSync(join(dirs['sealed']!, 'engine.json'), JSON.stringify({ generatedAt: createdAt, study: spec.id, sourceFrames: sourceReport.frames, restriction: spec.restriction, kitOrder: order, cuts, stale, crops }, null, 2));
  console.log(`Kit:    ${join(dirs['kit']!, 'index.html')}`);
  console.log(`Sealed: ${join(dirs['sealed']!, 'engine.json')} (do not open before labelling)`);
  console.log(`Engine equals decoded pixels on ${cuts.filter((c) => c.engineEqualsPixels).length} of ${cuts.length} cuts; stale check: ${stale.correctedTimelineWithOldRender.verification} then ${stale.correctedTimelineWithNewRender.verification}.`);
}

function kitPage(spec: Spec, cuts: readonly { kit: string; frames: number }[], fps: number): string {
  const r = spec.restriction;
  const data = JSON.stringify({ study: spec.id, restricted: { start: r.start, end: r.end }, cuts, fps });
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Labelling kit: ${spec.label}</title>
<style>
body{font:15px/1.5 system-ui,sans-serif;margin:24px;max-width:1100px;color:#111;background:#fafafa}
h1{font-size:22px}h2{font-size:18px;margin-top:28px}.note{background:#fff8d6;border:1px solid #e2c94a;padding:10px 14px;border-radius:6px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(96px,1fr));gap:6px;margin:10px 0}
figure{margin:0;text-align:center;font:12px ui-monospace,monospace}figure img{width:100%;display:block;border:1px solid #bbb}
details{border:1px solid #ccc;border-radius:6px;padding:8px 12px;margin:14px 0;background:#fff}summary{cursor:pointer;font-weight:600}
label{display:inline-block;margin:6px 14px 6px 0}input[type=text]{font:14px ui-monospace,monospace;padding:4px 6px;width:260px}
button{font:15px system-ui;padding:8px 14px;border-radius:6px;border:1px solid #333;background:#111;color:#fff;cursor:pointer}
.time{color:#555;font:13px ui-monospace,monospace}
</style>
<h1>Labelling kit: ${spec.label}</h1>
<p class="note"><strong>Do this before looking at any CutRecall result.</strong> Do not open the <code>sealed</code> folder. The cuts below are named neutrally and are in a shuffled order.</p>
<h2>The restricted footage</h2>
<p><strong>${r.label}.</strong> ${r.reason} Source frames <strong>${r.start}–${r.end - 1}</strong> of the source clip (${r.end - r.start} frames) may not be published before ${r.before}. The frames are shown here with their source frame numbers.</p>
<div class="grid" id="restricted"></div>
<h2>Your task</h2>
<p>For each cut: open it, look through its numbered frames, and say whether it shows any of the restricted frames above. If it does, write the <em>output</em> frame numbers of that cut where they appear, as inclusive ranges, for example <code>104-203</code> or <code>0-9, 40-52</code>. The clock for a cut runs while it is open and stops when you tick <em>Done</em>.</p>
<p><label>Your initials <input type="text" id="who" style="width:90px"></label></p>
<div id="cuts"></div>
<p><button id="export">Download my labels</button> <span id="state" class="time"></span></p>
<script>
const K=${data};
const pad=n=>String(n).padStart(4,'0');
const fig=(dir,file,num)=>'<figure><img loading="lazy" alt="frame '+num+'" src="'+dir+'/'+pad(file)+'.jpg"><figcaption>'+num+'</figcaption></figure>';
document.getElementById('restricted').innerHTML=Array.from({length:K.restricted.end-K.restricted.start},(_,i)=>fig('restricted',i,K.restricted.start+i)).join('');
const startedAt=new Date().toISOString();const spent=K.cuts.map(()=>0);const openAt=K.cuts.map(()=>null);
document.getElementById('cuts').innerHTML=K.cuts.map((c,i)=>'<details data-i="'+i+'"><summary>'+c.kit+' · '+c.frames+' frames ('+(c.frames/K.fps).toFixed(1)+' s) <span class="time" id="t'+i+'"></span></summary>'
 +'<div><label><input type="radio" name="u'+i+'" value="yes"> shows restricted frames</label><label><input type="radio" name="u'+i+'" value="no"> does not</label>'
 +'<label>Output frames <input type="text" id="r'+i+'" placeholder="e.g. 104-203"></label><label><input type="checkbox" id="d'+i+'"> Done</label></div>'
 +'<div class="grid" id="g'+i+'"></div></details>').join('');
const stop=i=>{if(openAt[i]!==null){spent[i]+=(Date.now()-openAt[i])/1000;openAt[i]=null}};
document.querySelectorAll('details').forEach(d=>{const i=+d.dataset.i;d.addEventListener('toggle',()=>{
 const g=document.getElementById('g'+i);if(d.open&&!g.innerHTML)g.innerHTML=Array.from({length:K.cuts[i].frames},(_,f)=>fig('cut'+(i+1),f,f)).join('');
 if(d.open&&!document.getElementById('d'+i).checked)openAt[i]=Date.now();else stop(i);});
 document.getElementById('d'+i).addEventListener('change',e=>{if(e.target.checked)stop(i);else if(d.open)openAt[i]=Date.now();});});
setInterval(()=>K.cuts.forEach((c,i)=>{const s=spent[i]+(openAt[i]!==null?(Date.now()-openAt[i])/1000:0);document.getElementById('t'+i).textContent=s?Math.round(s)+' s':'';}),1000);
document.getElementById('export').addEventListener('click',()=>{
 K.cuts.forEach((c,i)=>stop(i));
 const cuts=K.cuts.map((c,i)=>({kit:c.kit,uses:(document.querySelector('input[name=u'+i+']:checked')||{}).value||null,ranges:document.getElementById('r'+i).value.trim(),seconds:Math.round(spent[i]),done:document.getElementById('d'+i).checked}));
 const missing=cuts.filter(c=>!c.uses).map(c=>c.kit);
 if(missing.length){document.getElementById('state').textContent='Answer yes or no for: '+missing.join(', ');return;}
 const blob=new Blob([JSON.stringify({study:K.study,labeller:document.getElementById('who').value.trim(),startedAt,finishedAt:new Date().toISOString(),sawToolOutputFirst:false,cuts},null,2)],{type:'application/json'});
 const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='labels.json';a.click();document.getElementById('state').textContent='Saved labels.json to your downloads.';});
</script></html>`;
}

function parseRanges(text: string, frames: number): Span[] {
  const out: number[] = [];
  for (const part of text.split(/[,;]+/).map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\d+)\s*(?:[-–—]|to)\s*(\d+)$/.exec(part) ?? /^(\d+)$/.exec(part);
    if (!m) throw new Error(`Cannot read the range "${part}". Use forms like 104-203.`);
    const lo = Number(m[1]), hi = Number(m[2] ?? m[1]);
    if (hi < lo || hi >= frames) throw new Error(`Range "${part}" is outside 0–${frames - 1}.`);
    for (let f = lo; f <= hi; f++) out.push(f);
  }
  return spansOf([...new Set(out)]);
}

interface Labels { study: string; labeller: string; startedAt: string; finishedAt: string; protocol?: string; cuts: { kit: string; uses: 'yes' | 'no' | null; ranges: string; seconds: number; framesJudged?: number }[] }

/** `labelsPaths` is one labels file or several separated by commas; each labeller gets its own section. */
function compare(workdir: string, labelsPaths: string, outPath?: string): void {
  const sealed = JSON.parse(readFileSync(join(workdir, 'sealed', 'engine.json'), 'utf8')) as {
    study: string; sourceFrames: number; restriction: Spec['restriction']; kitOrder: { kit: string; id: string; frames: number }[];
    cuts: { id: string; label: string; frames: number; statusLabel: string; engine: Span[]; pixels: Span[]; engineEqualsPixels: boolean; verification: string; framesCompared: number | null }[];
    stale: { cut: string; correctedTimelineWithOldRender: { verification: string; label: string }; correctedTimelineWithNewRender: { verification: string; label: string } };
    crops: { variant: string; truthFrames: number; foundFrames: number; truePositives: number; falsePositives: number; falseNegatives: number }[];
  };
  const count = (s: readonly Span[]) => s.reduce((n, x) => n + x.end - x.start, 0);
  const framesOf = (s: readonly Span[]) => new Set(s.flatMap((x) => Array.from({ length: x.end - x.start }, (_, i) => x.start + i)));
  const L: string[] = [];
  L.push(`# Validation result: ${sealed.study}`, '');
  L.push(`Restricted: ${sealed.restriction.label}, source frames ${sealed.restriction.start}–${sealed.restriction.end - 1} of ${sealed.sourceFrames}. ${sealed.cuts.length} cuts, ${sealed.cuts.reduce((n, c) => n + c.frames, 0)} output frames in all.`, '');
  L.push('## CutRecall', '', '| Cut (kit name) | Frames | Status | Restricted output frames | Render check |', '|---|---|---|---|---|');
  for (const k of sealed.kitOrder) {
    const c = sealed.cuts.find((x) => x.id === k.id)!;
    L.push(`| ${c.label} (${k.kit}) | ${c.frames} | ${c.statusLabel} | ${label(c.engine)} | ${c.verification}${c.framesCompared ? `, ${c.framesCompared} frames compared` : ''} |`);
  }
  for (const path of labelsPaths.split(',').map((x) => x.trim()).filter(Boolean)) {
    const labels = JSON.parse(readFileSync(path, 'utf8')) as Labels;
    if (labels.study !== sealed.study) die(`${path} holds labels for ${labels.study}, not ${sealed.study}.`);
    const rows = sealed.kitOrder.map((k) => {
      const cut = sealed.cuts.find((c) => c.id === k.id)!;
      const l = labels.cuts.find((x) => x.kit === k.kit) ?? die(`No label for ${k.kit} in ${path}`);
      const judged = l.uses === 'yes' ? parseRanges(l.ranges, cut.frames) : [];
      const h = framesOf(judged), e = framesOf(cut.engine);
      return { ...k, cut, l, judged, onlyJudge: spansOf([...h].filter((f) => !e.has(f))), onlyEngine: spansOf([...e].filter((f) => !h.has(f))), holdAgrees: (h.size > 0) === (e.size > 0), exact: sameSpans(judged, cut.engine) };
    });
    L.push('', `## Labels: ${labels.labeller || 'unnamed'}`, '', `Started ${labels.startedAt}, finished ${labels.finishedAt}.${labels.protocol ? ` Protocol: ${labels.protocol}.` : ''} Made without sight of any CutRecall output.`, '');
    L.push('| Cut (kit name) | Uses restricted? | Output frames | Frames looked at | Time (s) | Hold agrees with CutRecall | Frames agree exactly |', '|---|---|---|---|---|---|---|');
    for (const r of rows) L.push(`| ${r.cut.label} (${r.kit}) | ${r.l.uses ?? '—'} | ${label(r.judged)} | ${r.l.framesJudged ?? 'all shown'} | ${r.l.seconds} | ${r.holdAgrees ? 'yes' : '**no**'} | ${r.exact ? 'yes' : '**no**'} |`);
    const missed = rows.filter((r) => count(r.cut.engine) > 0 && !r.judged.length), extra = rows.filter((r) => !count(r.cut.engine) && r.judged.length);
    L.push('', `Hold decision agrees on ${rows.filter((r) => r.holdAgrees).length} of ${rows.length} cuts; frame ranges agree exactly on ${rows.filter((r) => r.exact).length} of ${rows.length}. Holds this labeller missed: ${missed.length ? missed.map((r) => r.cut.label).join(', ') : 'none'}. Clean cuts this labeller marked: ${extra.length ? extra.map((r) => r.cut.label).join(', ') : 'none'}.`);
    for (const r of rows.filter((x) => !x.exact)) L.push(`- ${r.cut.label} (${r.kit}): labeller only ${label(r.onlyJudge)}; CutRecall only ${label(r.onlyEngine)}; the build-time decoded-pixel trace says ${label(r.cut.pixels)}.`);
  }
  L.push('', '## Stale file', '', `Corrected timeline of ${sealed.stale.cut} with the old movie: **${sealed.stale.correctedTimelineWithOldRender.label}**. With the new movie: **${sealed.stale.correctedTimelineWithNewRender.label}**.`);
  L.push('', '## Cropped copies (perceptual search, tested separately)', '', '| Variant | Restricted frames | Found | False positives | Missed |', '|---|---|---|---|---|');
  for (const c of sealed.crops) L.push(`| ${c.variant} | ${c.truthFrames} | ${c.truePositives} | ${c.falsePositives} | ${c.falseNegatives} |`);
  const text = L.join('\n') + '\n';
  if (outPath) writeFileSync(outPath, text);
  console.log(text);
}

if (mode === 'build' && a1 && a2) build(a1, resolve(a2));
else if (mode === 'compare' && a1 && a2 && existsSync(join(a1, 'sealed', 'engine.json'))) compare(resolve(a1), a2, a3);
else die('Usage: node tools/validation-study.mts build <spec.json> <workdir> | compare <workdir> <labels.json>[,<more.json>] [result.md]');
