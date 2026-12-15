/**
 * One offline verification command. Needs only Node (no Python, FFmpeg or network).
 * Recomputes the reference outcomes from the bundled OTIO text and compares them with
 * independent answers: the kit answer key and the decoded-pixel labels of the second project.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { addEdits, analyzeCampaign, importBundledTimeline, loadSample, planRepairs, setDeliveryEdit, setPublishAt, setRestrictionSpan, type Campaign, type SampleBundle } from '../packages/engine/src/index.ts';

const root = resolve(import.meta.dirname, '..');
const read = (p: string) => JSON.parse(readFileSync(resolve(root, p), 'utf8'));
let failures = 0;
const check = (ok: boolean, label: string) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) failures++;
};

const racing = read('static/workbench/public/samples/racing.json') as SampleBundle;
const expected = read('kit/fixtures/expected.json');
function scenario(end: number, versions: Record<string, string>, publishAt: Record<string, string>): Campaign {
  let c = setRestrictionSpan(loadSample(racing).campaign, 'embargo-7', 240, end);
  for (const [id, v] of Object.entries(versions)) {
    const r = importBundledTimeline(racing, `${id}-${v}.otio`);
    if (!r.ok) throw new Error('import');
    c = setDeliveryEdit(addEdits(c, r.edits), id, r.root);
  }
  for (const [id, t] of Object.entries(publishAt)) c = setPublishAt(c, id, t);
  return c;
}
const blocked = (c: Campaign) => Object.fromEntries(analyzeCampaign(c).deliveries.filter((d) => d.violations.length).map((d) => [d.delivery.id, [d.affectedSpans[0]!.start, d.affectedSpans[0]!.end]]));

for (const cs of expected.cases) {
  const c = scenario(cs.endExclusive, cs.versions ?? {}, cs.publishAt ?? {});
  const got = blocked(c);
  check(JSON.stringify(got) === JSON.stringify(cs.blockedOutputRanges) || JSON.stringify(Object.fromEntries(Object.entries(got).sort())) === JSON.stringify(Object.fromEntries(Object.entries(cs.blockedOutputRanges).sort())), `kit case ${cs.id}: ${JSON.stringify(got)}`);
  if (cs.minimumEditCost !== undefined) {
    const p = planRepairs(c);
    check(p.solve.status === 'optimal' && p.solve.cost === cs.minimumEditCost, `kit case ${cs.id}: minimum edit cost ${p.solve.cost} (${p.solve.status})`);
  }
}
let boundaries = 0;
for (let end = 241; end <= 264; end++) {
  const b = blocked(scenario(end, {}, {}));
  const ok = Object.keys(b).length === (end <= 252 ? 2 : 3) && b['launch']![1] === 204 + end - 240 && (end <= 252 || b['bumper']![1] === 24 + end - 252);
  if (ok) boundaries++;
}
check(boundaries === 24, `24 end boundaries (${boundaries} passed)`);

const doc = read('static/workbench/public/samples/documentary.json') as SampleBundle;
const labels = read('fixtures/documentary/labels.json').outputSpans as Record<string, number[][]>;
const a = analyzeCampaign(loadSample(doc).campaign);
const files: Record<string, string> = { documentary: 'doc-v2', trailer: 'trailer-v1', short: 'short-v1', reel: 'reel-v1', insta: 'insta-v1', regional: 'regional-v1', sponsor: 'sponsor-v1' };
for (const d of a.deliveries) {
  const spans = [...d.violations, ...d.outsidePolicy].flatMap((f) => f.outputSpans).map((s) => [s.start, s.end]);
  check(JSON.stringify(spans) === JSON.stringify(labels[files[d.delivery.id]!]), `Harbour Lights ${d.delivery.id}: engine ${JSON.stringify(spans)} = pixel labels`);
}
const verified = [...analyzeCampaign(loadSample(racing).campaign).deliveries, ...a.deliveries].filter((d) => d.verification.state === 'decoded-match');
check(verified.length === 11, `${verified.length} renders match their timelines frame by frame (precomputed media reports)`);
console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED');
process.exit(failures ? 1 : 0);
