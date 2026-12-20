/**
 * Measures the perceptual search on known positives and controls built from the Harbour Lights media.
 * Variants are made with FFmpeg: lossy re-encode, 10% crop + rescale, 9:16 vertical crops, a single inserted
 * frame, a clean alternate take, and black frames. Each case runs twice: whole-frame hashes only, and whole
 * frame plus the 12 crop-region hashes the media helper stores for source media. Ground truth comes from the decoded-pixel labels of the originals.
 * Writes docs/measurements/fingerprint.json. Requires FFmpeg.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { mediaReport, ffmpegPath } from './media-helper/media.mts';
import { alignSequences } from '../packages/engine/src/fingerprint.ts';

const root = resolve(import.meta.dirname, '..');
const doc = join(root, 'fixtures', 'documentary');
const tmp = join(root, 'tmp', 'fp');
mkdirSync(tmp, { recursive: true });
const ff = (...a: string[]) => {
  const r = spawnSync(ffmpegPath(), ['-loglevel', 'error', '-y', '-nostdin', ...a], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
};
const FACE = { start: 300, end: 324 };
const src = mediaReport(join(doc, 'media', 'ferry_a.mp4'), undefined, { regions: true });
const queries: Record<string, (string | string[])[]> = {
  'whole frame': src.dhash.slice(FACE.start, FACE.end),
  'whole frame + crop regions': src.dhash.slice(FACE.start, FACE.end).map((h, i) => [h, ...src.regionDhash![FACE.start + i]!]),
};
const labels = JSON.parse(readFileSync(join(doc, 'labels.json'), 'utf8')).outputSpans as Record<string, [number, number][]>;

const trailer = join(doc, 'exports', 'trailer-v1.mp4');
ff('-i', trailer, '-c:v', 'libx264', '-crf', '32', '-pix_fmt', 'yuv420p', join(tmp, 'trailer-crf32.mp4'));
ff('-i', trailer, '-vf', 'crop=ih*9/16:ih:(iw-ih*9/16)/2:0,scale=216:384', '-c:v', 'libx264', '-crf', '23', '-pix_fmt', 'yuv420p', join(tmp, 'trailer-vertical.mp4'));
ff('-i', trailer, '-vf', 'crop=ih*9/16:ih:iw*0.2:0,scale=216:384', '-c:v', 'libx264', '-crf', '23', '-pix_fmt', 'yuv420p', join(tmp, 'trailer-vertical-left.mp4'));
ff('-i', trailer, '-vf', 'crop=iw*0.9:ih*0.9,scale=384:216', '-c:v', 'libx264', '-crf', '23', '-pix_fmt', 'yuv420p', join(tmp, 'trailer-crop.mp4'));
// Insert one unrelated frame at output 20 (inside the restricted run).
ff('-i', trailer, '-i', join(doc, 'media', 'interview_b.mp4'), '-filter_complex', '[0:v]trim=end_frame=20,setpts=PTS-STARTPTS[a];[1:v]trim=start_frame=5:end_frame=6,setpts=PTS-STARTPTS[b];[0:v]trim=start_frame=20,setpts=PTS-STARTPTS[c];[a][b][c]concat=n=3:v=1[v]', '-map', '[v]', '-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv420p', join(tmp, 'trailer-insert.mp4'));
ff('-f', 'lavfi', '-i', 'color=black:s=384x216:r=24000/1001:d=2', '-c:v', 'libx264', '-qp', '0', '-pix_fmt', 'yuv420p', join(tmp, 'black.mp4'));

const cases: { name: string; file: string; truth: [number, number][] }[] = [
  { name: 'trailer, lossless original', file: trailer, truth: labels['trailer-v1']! },
  { name: 'trailer, lossy re-encode CRF 32', file: join(tmp, 'trailer-crf32.mp4'), truth: labels['trailer-v1']! },
  { name: 'trailer, 10% crop and rescale', file: join(tmp, 'trailer-crop.mp4'), truth: labels['trailer-v1']! },
  { name: 'trailer, 9:16 vertical crop (centre)', file: join(tmp, 'trailer-vertical.mp4'), truth: labels['trailer-v1']! },
  { name: 'trailer, 9:16 vertical crop (off centre, 20%)', file: join(tmp, 'trailer-vertical-left.mp4'), truth: labels['trailer-v1']! },
  { name: 'trailer, one frame inserted at 20', file: join(tmp, 'trailer-insert.mp4'), truth: [[8, 20], [21, 33]] },
  { name: 'short, reversed', file: join(doc, 'exports', 'short-v1.mp4'), truth: labels['short-v1']! },
  { name: 'sponsor, freeze frame', file: join(doc, 'exports', 'sponsor-v1.mp4'), truth: labels['sponsor-v1']! },
  { name: 'control: regional (trims frames away)', file: join(doc, 'exports', 'regional-v1.mp4'), truth: [] },
  { name: 'control: documentary v2 (clean re-cut)', file: join(doc, 'exports', 'doc-v2.mp4'), truth: [] },
  { name: 'control: clean alternate take', file: join(doc, 'media', 'ferry_alt.mp4'), truth: [] },
  { name: 'control: black frames', file: join(tmp, 'black.mp4'), truth: [] },
];

const results = [];
const reports = new Map(cases.map((c) => [c.file, mediaReport(c.file)]));
for (const [mode, query] of Object.entries(queries))
for (const maxDistance of [4, 8, 12]) {
  for (const c of cases) {
    const rep = reports.get(c.file)!;
    const res = alignSequences(query, rep.dhash, { maxDistance });
    const found = new Set<number>();
    for (const r of res.runs.filter((x) => x.confidence === 'aligned')) for (let f = r.target.start; f < r.target.end; f++) found.add(f);
    const truth = new Set<number>();
    for (const [s, e] of c.truth) for (let f = s; f < e; f++) truth.add(f);
    const tp = [...found].filter((f) => truth.has(f)).length;
    results.push({ mode, maxDistance, case: c.name, truthFrames: truth.size, foundFrames: found.size, truePositives: tp, falsePositives: found.size - tp, falseNegatives: truth.size - tp, runs: res.runs.map((r) => ({ target: r.target, direction: r.direction, frames: r.frames, meanDistance: r.meanDistance, confidence: r.confidence })) });
  }
}
writeFileSync(join(root, 'docs', 'measurements', 'fingerprint.json'), JSON.stringify({ date: new Date().toISOString(), query: 'ferry_a frames 300-323 dhash; modes: whole frame only, and whole frame plus 20 crop regions (centre 90%, centre 80%, centre square, seventeen 9:16 windows); region hashes must match within min(5, d)', results }, null, 2));
for (const r of results) console.log(`${r.mode.padEnd(27)} d<=${r.maxDistance}  ${r.case.padEnd(46)} truth ${String(r.truthFrames).padStart(2)}  found ${String(r.foundFrames).padStart(3)}  FP ${String(r.falsePositives).padStart(3)}  FN ${String(r.falseNegatives).padStart(2)}`);
