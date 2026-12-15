/**
 * Local media helper CLI. Runs on the operator's device; footage never leaves it.
 *   node tools/media-helper/cli.mts report <video> [out.json]   write a cutrecall.mediareport/1
 *   node tools/media-helper/cli.mts verify-samples              re-decode bundled sample media and compare reports
 *   node tools/media-helper/cli.mts locate <query.json> <target.json>  perceptual search of query frames in a target
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { mediaReport } from './media.mts';
import { alignSequences } from './fingerprint.mts';

const [cmd, ...args] = process.argv.slice(2);
const root = resolve(import.meta.dirname, '..', '..');

if (cmd === 'report') {
  const r = mediaReport(resolve(args[0]!));
  const out = args[1] ?? `${basename(args[0]!)}.mediareport.json`;
  writeFileSync(out, JSON.stringify(r));
  console.log(`${out}: ${r.frames} frames, ${r.width}x${r.height}, sha256 ${r.sha256.slice(0, 16)}`);
} else if (cmd === 'verify-samples') {
  let bad = 0;
  for (const [name, dirs] of [['racing', ['kit/fixtures/media', 'kit/fixtures/exports', 'fixtures/racing-extra']], ['documentary', ['fixtures/documentary/media', 'fixtures/documentary/exports']]] as const) {
    const b = JSON.parse(readFileSync(resolve(root, 'static/workbench/public/samples', `${name}.json`), 'utf8'));
    for (const rep of b.mediaReports) {
      const p = dirs.map((d) => resolve(root, d, rep.fileName)).find((x) => existsSync(x));
      if (!p) {
        console.log(`SKIP ${rep.fileName}: original not present`);
        continue;
      }
      const fresh = mediaReport(p, rep.generatedAt);
      const ok = fresh.sha256 === rep.sha256 && JSON.stringify(fresh.frameHashes) === JSON.stringify(rep.frameHashes);
      if (!ok) bad++;
      console.log(`${ok ? 'PASS' : 'FAIL'} ${name}/${rep.fileName}: ${fresh.frames} decoded frames`);
    }
  }
  process.exit(bad ? 1 : 0);
} else if (cmd === 'locate') {
  const q = JSON.parse(readFileSync(args[0]!, 'utf8'));
  const t = JSON.parse(readFileSync(args[1]!, 'utf8'));
  console.log(JSON.stringify(alignSequences(q.dhash, t.dhash, { maxDistance: Number(args[2] ?? 8) }), null, 2));
} else {
  console.log('usage: report <video> [out] | verify-samples | locate <query.json> <target.json> [maxHamming]');
  process.exit(2);
}
