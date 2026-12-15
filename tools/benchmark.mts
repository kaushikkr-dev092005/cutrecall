/**
 * Reproducible benchmark. Prints measured numbers only; nothing here is estimated.
 * 1. Baselines vs CutRecall on the two labeled sample projects.
 * 2. Seeded scale test with repeated sources, nested sequences, unmapped deliveries and many schedules.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { cpus, totalmem, platform, release } from 'node:os';
import { resolve } from 'node:path';
import {
  analyzeCampaign,
  loadSample,
  planRepairs,
  setRestrictionSpan,
  rat,
  DEFAULT_COSTS,
  ExposureCache,
  type Campaign,
  type EditRevision,
  type Placement,
} from '../packages/engine/src/index.ts';

const root = resolve(import.meta.dirname, '..');
const sample = (n: string) => loadSample(JSON.parse(readFileSync(resolve(root, 'static/workbench/public/samples', `${n}.json`), 'utf8'))).campaign;
const out: Record<string, unknown> = {
  machine: { cpu: cpus()[0]?.model, cores: cpus().length, memGB: Math.round(totalmem() / 2 ** 30), os: `${platform()} ${release()}`, node: process.version },
  date: new Date().toISOString(),
};

function baselines(name: string, c: Campaign, truth: Record<string, boolean>) {
  const a = analyzeCampaign(c);
  const r = c.restrictions[0]!;
  const usesSource = (d: (typeof a.deliveries)[number]) => d.checked.some((x) => x.includes(`${r.asset.id}@${r.asset.revision}`) && !x.endsWith('source not used'));
  const lift = r.before ? Date.parse(r.before) : Infinity;
  const rows = a.deliveries.map((d) => ({
    id: d.delivery.id,
    truth: truth[d.delivery.id] ?? false,
    b1: usesSource(d),
    b2: usesSource(d) && Date.parse(d.delivery.publishAt) < lift,
    cr: d.status === 'hold',
  }));
  const score = (k: 'b1' | 'b2' | 'cr') => ({ holds: rows.filter((x) => x[k]).length, falseHolds: rows.filter((x) => x[k] && !x.truth).length, missed: rows.filter((x) => !x[k] && x.truth).length });
  const plan = planRepairs(c, {}, a);
  return {
    name,
    deliveries: rows.length,
    truthHolds: rows.filter((x) => x.truth).length,
    baselineSourceOnly: score('b1'),
    baselineSourceAndTime: score('b2'),
    cutrecall: { ...score('cr'), affectedFrames: a.deliveries.reduce((n, d) => n + d.affectedFrames, 0), reviews: a.counts['review-required'] },
    repair: { cost: plan.solve.cost, status: plan.solve.status, edits: plan.chosen.length, distinctReExports: plan.reExports.length, runnerUpCost: plan.runnerUp?.cost ?? null },
  };
}

// Ground truth: racing from the brief's reference table at end 253; documentary from decoded-pixel labels.
const racing253 = setRestrictionSpan(sample('racing'), 'embargo-7', 240, 253);
const docLabels = JSON.parse(readFileSync(resolve(root, 'fixtures/documentary/labels.json'), 'utf8')).outputSpans as Record<string, unknown[]>;
const docFile: Record<string, string> = { documentary: 'doc-v2', trailer: 'trailer-v1', short: 'short-v1', reel: 'reel-v1', insta: 'insta-v1', regional: 'regional-v1', sponsor: 'sponsor-v1' };
out['baselines'] = [
  baselines('racing, restriction 240-252 (+1 frame)', racing253, { launch: true, short: true, bumper: true, bts: false }),
  baselines('documentary, consent withdrawn 300-323', sample('documentary'), Object.fromEntries(Object.entries(docFile).map(([k, f]) => [k, (docLabels[f]?.length ?? 0) > 0]))),
];

// ---------------------------------------------------------------- scale
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

function synth(seed: number, nAssets: number, nNested: number, nDeliveries: number, clipsPer: number): Campaign {
  const rnd = lcg(seed);
  const ri = (n: number) => Math.floor(rnd() * n);
  const assets = [
    ...Array.from({ length: nAssets }, (_, i) => ({ kind: 'asset' as const, id: `a${i}`, revision: 1, label: `a${i}`, rate: rat(24), available: { start: 0, end: 2000 }, identity: 'declared' as const })),
    { kind: 'asset' as const, id: 'clean', revision: 1, label: 'clean alternate', rate: rat(24), available: { start: 0, end: 2000 }, identity: 'declared' as const },
  ];
  const mkEdit = (id: string, n: number, nestedPool: string[]): EditRevision => {
    const ps: Placement[] = [];
    let pos = 0;
    for (let i = 0; i < n; i++) {
      const len = 12 + ri(60);
      const nested = nestedPool.length && rnd() < 0.15;
      ps.push({
        occurrenceId: `p${i}`,
        label: `c${i}`,
        child: nested ? { kind: 'edit', id: nestedPool[ri(nestedPool.length)]!, revision: 1 } : rnd() < 0.02 ? { kind: 'unresolved', ref: `x${i}.mov` } : { kind: 'asset', id: `a${ri(nAssets)}`, revision: 1 },
        parentSpan: { start: pos, end: pos + len },
        mapping: rnd() < 0.05 ? { kind: 'reverse', end: 100 + ri(1800) } : { kind: 'linear', s0: rat(ri(1900)), r: rnd() < 0.05 ? rat(1, 2) : rat(1) },
        track: { index: rnd() < 0.1 ? 1 : 0, name: 'V', kind: 'video' },
        enabled: true,
        certainty: 'exact',
      });
      pos += len;
    }
    return { id, revision: 1, label: id, rate: rat(24), duration: pos, placements: ps, warnings: [], sourceDigest: id, origin: 'cutrecall-json' };
  };
  const nestedIds = Array.from({ length: nNested }, (_, i) => `n${i}`);
  const edits = [...nestedIds.map((id) => mkEdit(id, 20, [])), ...Array.from({ length: nDeliveries }, (_, i) => mkEdit(`d${i}`, clipsPer, nestedIds))];
  const base = Date.parse('2026-12-20T12:30:00Z');
  return {
    schema: 'cutrecall.campaign/1', id: `synth-${seed}`, label: 'synthetic scale', synthetic: true, zone: 'UTC', assets, edits,
    deliveries: Array.from({ length: nDeliveries }, (_, i) => ({ id: `d${i}`, label: `d${i}`, edit: { id: `d${i}`, revision: 1 }, publishAt: new Date(base + (ri(240) - 120) * 60_000).toISOString(), zone: 'UTC', region: 'IN', outlet: 'web' })),
    restrictions: Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, revision: 1, label: `r${i}`, asset: { id: `a${ri(nAssets)}`, revision: 1 }, span: { start: 200 + ri(1500), end: 0 }, before: new Date(base).toISOString(), reason: '', authority: '' })).map((r) => ({ ...r, span: { start: r.span.start, end: r.span.start + 1 + ri(48) } })),
    alternates: Array.from({ length: nAssets }, (_, i) => ({ for: { id: `a${i}`, revision: 1 }, asset: { id: 'clean', revision: 1 }, note: 'synthetic clean take', approvedBy: 'benchmark' })), manifests: [], mediaReports: [], approvals: [], costModel: DEFAULT_COSTS,
  };
}

function time(f: () => void, n: number) {
  const ts: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    f();
    ts.push(performance.now() - t);
  }
  ts.sort((a, b) => a - b);
  const q = (p: number) => Math.round(ts[Math.min(ts.length - 1, Math.floor(p * ts.length))]! * 100) / 100;
  return { runs: n, medianMs: q(0.5), p95Ms: q(0.95), maxMs: q(1) };
}

const scale: unknown[] = [];
for (const [nA, nN, nD, clips] of [[20, 10, 50, 40], [50, 40, 200, 60], [100, 80, 500, 80]] as const) {
  const c = synth(20261215, nA, nN, nD, clips);
  const placements = c.edits.reduce((n, e) => n + e.placements.length, 0);
  const a = analyzeCampaign(c);
  const clones = Array.from({ length: 7 }, () => structuredClone(c));
  let ci = 0;
  const full = time(() => analyzeCampaign(clones[ci++]!), 7);
  // Incremental: change one delivery, reuse cached unchanged branches (unchanged edit objects are shared).
  const cache = new ExposureCache();
  analyzeCampaign(c, { cache });
  const changed = { ...c, edits: c.edits.map((e) => (e.id === 'd0' ? { ...e, placements: e.placements.slice(1) } : e)) };
  const inc = time(() => analyzeCampaign(changed, { cache }), 7);
  // Correctness check: incremental and cold rebuild agree.
  const coldChanged = analyzeCampaign(structuredClone(changed));
  const warmChanged = analyzeCampaign(changed, { cache });
  const agree = JSON.stringify(coldChanged.deliveries.map((d) => [d.status, d.affectedSpans])) === JSON.stringify(warmChanged.deliveries.map((d) => [d.status, d.affectedSpans]));
  if (!agree) throw new Error('incremental analysis disagrees with full rebuild');
  const planT = time(() => planRepairs(c, { timeBudgetMs: 2000 }, a), 3);
  const plan = planRepairs(c, { timeBudgetMs: 2000 }, a);
  scale.push({ assets: nA, nested: nN, deliveries: nD, placements, holds: a.counts.hold, reviews: a.counts['review-required'], fullAnalysisCold: full, incrementalWithCache: inc, incrementalAgreesWithFullRebuild: agree, cacheHitsLastRun: cache.stats.hits, plan: { ...planT, status: plan.solve.status, method: plan.solve.method, candidates: plan.candidates.length, cost: plan.solve.cost } });
}
out['scale'] = scale;
mkdirSync(resolve(root, 'docs', 'measurements'), { recursive: true });
writeFileSync(resolve(root, 'docs', 'measurements', 'benchmark.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
