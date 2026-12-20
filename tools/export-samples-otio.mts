/** Writes every sample delivery timeline, plus the repaired bumper, as OTIO into tmp/otio for tools/check_otio_export.py. */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { exportOtio, loadSample, editKey, setRestrictionSpan, planRepairs } from '../packages/engine/src/index.ts';
mkdirSync('tmp/otio', { recursive: true });
for (const n of ['racing', 'documentary']) {
  const c = loadSample(JSON.parse(readFileSync(`static/workbench/public/samples/${n}.json`, 'utf8'))).campaign;
  for (const k of new Set(c.deliveries.map((d) => editKey(d.edit)))) writeFileSync(`tmp/otio/${n}-${k.replace('@', '-')}.otio`, exportOtio(c, k).text);
}
const c = setRestrictionSpan(loadSample(JSON.parse(readFileSync('static/workbench/public/samples/racing.json', 'utf8'))).campaign, 'embargo-7', 240, 253);
const replacement = c.edits.find(e => e.id === 'teaser' && e.revision === 2)!;
writeFileSync('tmp/otio/repaired-teaser-2.otio', exportOtio(c, editKey(replacement)).text);
const after = planRepairs(c).after!.campaign;
const k = editKey(after.deliveries.find((d) => d.id === 'bumper')!.edit);
writeFileSync(`tmp/otio/repaired-${k.replace('@', '-')}.otio`, exportOtio(after, k).text);
