/**
 * Weighted set cover with conflicts and shared downstream effort.
 * cost(plan) = sum(editCost) + reExportWeight * |union(reExports)| + reviewWeight * |union(reviews)|
 */
export interface CoverItem {
  readonly id: string;
  readonly covers: readonly string[];
  readonly editCost: number;
  readonly reExports: readonly string[];
  readonly reviews: readonly string[];
  /** Items touching the same key are mutually exclusive. */
  readonly touches: readonly string[];
}

export interface SolveOptions {
  readonly reExportWeight?: number;
  readonly reviewWeight?: number;
  readonly nodeLimit?: number;
  readonly timeBudgetMs?: number;
  readonly now?: () => number;
  readonly method?: 'auto' | 'exact' | 'greedy';
  /** Above this many candidates, 'auto' uses greedy only. */
  readonly exactCandidateLimit?: number;
}

export type SolveStatus = 'optimal' | 'best-found' | 'infeasible' | 'no-plan-found';

export interface SolveResult {
  readonly status: SolveStatus;
  readonly method: 'branch-and-bound' | 'greedy' | 'none';
  readonly chosen: readonly string[];
  readonly cost: number;
  readonly lowerBound: number;
  readonly nodes: number;
  readonly uncovered: readonly string[];
  readonly limits: { readonly nodeLimit: number; readonly timeBudgetMs: number; readonly stoppedEarly: boolean };
}

const validCost = (n: unknown): boolean => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** Branch-and-bound bounds are admissible only for finite, non-negative costs, so anything else is refused. */
function assertWeights(o: SolveOptions): void {
  if (o.reExportWeight !== undefined && !validCost(o.reExportWeight)) throw new RangeError(`reExportWeight must be a finite number >= 0, got ${String(o.reExportWeight)}`);
  if (o.reviewWeight !== undefined && !validCost(o.reviewWeight)) throw new RangeError(`reviewWeight must be a finite number >= 0, got ${String(o.reviewWeight)}`);
}
function assertEditCost(i: CoverItem): void {
  if (!validCost(i.editCost)) throw new RangeError(`editCost of "${i.id}" must be a finite number >= 0, got ${String(i.editCost)}`);
}
/** Throws RangeError when any edit cost or weight is negative, NaN or infinite. */
export function assertValidCosts(items: readonly CoverItem[], o: SolveOptions = {}): void {
  assertWeights(o);
  for (const i of items) assertEditCost(i);
}

export function planCost(items: readonly CoverItem[], o: SolveOptions = {}): number {
  assertWeights(o);
  const ex = new Set<string>(), rv = new Set<string>();
  let c = 0;
  for (const i of items) {
    assertEditCost(i);
    c += i.editCost;
    i.reExports.forEach((x) => ex.add(x));
    i.reviews.forEach((x) => rv.add(x));
  }
  return c + (o.reExportWeight ?? 0) * ex.size + (o.reviewWeight ?? 0) * rv.size;
}

const conflicts = (a: CoverItem, b: CoverItem): boolean => a.touches.some((t) => b.touches.includes(t));

export function greedy(reqs: readonly string[], items: readonly CoverItem[], o: SolveOptions = {}): { chosen: CoverItem[]; uncovered: string[] } {
  const need = new Set(reqs);
  const chosen: CoverItem[] = [];
  const sorted = [...items].sort((a, b) => a.id.localeCompare(b.id));
  while (need.size) {
    let best: CoverItem | null = null;
    let bestRatio = Infinity;
    for (const it of sorted) {
      if (chosen.includes(it) || chosen.some((c) => conflicts(c, it))) continue;
      const gain = it.covers.filter((r) => need.has(r)).length;
      if (!gain) continue;
      const marginal = planCost([...chosen, it], o) - planCost(chosen, o);
      const ratio = marginal / gain;
      if (ratio < bestRatio - 1e-12) {
        best = it;
        bestRatio = ratio;
      }
    }
    if (!best) break;
    chosen.push(best);
    best.covers.forEach((r) => need.delete(r));
  }
  // Redundancy removal: drop the most expensive items whose coverage is otherwise provided.
  for (const it of [...chosen].sort((a, b) => b.editCost - a.editCost || b.id.localeCompare(a.id))) {
    const rest = chosen.filter((c) => c !== it);
    const covered = new Set(rest.flatMap((c) => c.covers));
    if (it.covers.filter((r) => reqs.includes(r)).every((r) => covered.has(r))) chosen.splice(chosen.indexOf(it), 1);
  }
  return { chosen, uncovered: [...need] };
}

export function solveCover(reqs: readonly string[], items: readonly CoverItem[], o: SolveOptions = {}): SolveResult {
  assertValidCosts(items, o);
  const nodeLimit = o.nodeLimit ?? 200_000;
  const timeBudgetMs = o.timeBudgetMs ?? 2_000;
  const now = o.now ?? (() => Date.now());
  const unique = [...new Set(reqs)].sort();
  const coverable = new Set(items.flatMap((i) => i.covers));
  const impossible = unique.filter((r) => !coverable.has(r));
  const g = greedy(unique, items, o);
  const greedyCost = planCost(g.chosen, o);
  const method = o.method ?? 'auto';
  const limits = (stoppedEarly: boolean) => ({ nodeLimit, timeBudgetMs, stoppedEarly });
  // Infeasible is only reported when a requirement has no candidate at all (proven).
  if (impossible.length)
    return { status: 'infeasible', method: 'none', chosen: g.chosen.map((c) => c.id), cost: Infinity, lowerBound: Infinity, nodes: 0, uncovered: impossible, limits: limits(false) };
  const greedyComplete = g.uncovered.length === 0;
  if (method === 'greedy' || (method === 'auto' && items.length > (o.exactCandidateLimit ?? 60) && greedyComplete)) {
    if (!greedyComplete)
      return { status: 'no-plan-found', method: 'greedy', chosen: g.chosen.map((c) => c.id).sort(), cost: Infinity, lowerBound: lowerBoundFor(unique, [], items, o), nodes: 0, uncovered: g.uncovered, limits: limits(false) };
    return { status: 'best-found', method: 'greedy', chosen: g.chosen.map((c) => c.id).sort(), cost: greedyCost, lowerBound: lowerBoundFor(unique, [], items, o), nodes: 0, uncovered: [], limits: limits(false) };
  }
  const start = now();
  let best: CoverItem[] | null = g.uncovered.length ? null : g.chosen;
  let bestCost = best ? greedyCost : Infinity;
  let nodes = 0;
  let stopped = false;
  const byReq = new Map<string, CoverItem[]>();
  for (const r of unique) byReq.set(r, items.filter((i) => i.covers.includes(r)).sort((a, b) => a.editCost - b.editCost || a.id.localeCompare(b.id)));

  const rec = (chosen: CoverItem[], covered: Set<string>): void => {
    if (stopped) return;
    if (++nodes > nodeLimit || (nodes % 256 === 0 && now() - start > timeBudgetMs)) {
      stopped = true;
      return;
    }
    const cost = planCost(chosen, o);
    const open = unique.filter((r) => !covered.has(r));
    if (!open.length) {
      if (cost < bestCost - 1e-12 || (Math.abs(cost - bestCost) < 1e-12 && best && key(chosen) < key(best))) {
        best = [...chosen];
        bestCost = cost;
      }
      return;
    }
    let pick: string | null = null;
    let options: CoverItem[] = [];
    let bound = 0;
    for (const r of open) {
      const opts = byReq.get(r)!.filter((i) => !chosen.some((c) => c === i || conflicts(c, i)));
      if (!opts.length) return; // dead branch
      bound = Math.max(bound, opts[0]!.editCost);
      if (pick === null || opts.length < options.length) {
        pick = r;
        options = opts;
      }
    }
    if (cost + bound >= bestCost - 1e-12) return;
    for (const it of options) {
      const next = new Set(covered);
      it.covers.forEach((r) => next.add(r));
      rec([...chosen, it], next);
    }
  };
  rec([], new Set());
  const lb = stopped ? lowerBoundFor(unique, [], items, o) : bestCost;
  if (!best)
    return stopped
      ? { status: 'no-plan-found', method: 'branch-and-bound', chosen: [], cost: Infinity, lowerBound: lb, nodes, uncovered: unique, limits: limits(true) }
      : { status: 'infeasible', method: 'branch-and-bound', chosen: [], cost: Infinity, lowerBound: Infinity, nodes, uncovered: unique, limits: limits(false) };
  const finalBest = best as CoverItem[];
  return {
    status: stopped && bestCost > lb + 1e-12 ? 'best-found' : 'optimal',
    method: 'branch-and-bound',
    chosen: finalBest.map((c) => c.id).sort(),
    cost: bestCost,
    lowerBound: lb,
    nodes,
    uncovered: [],
    limits: { nodeLimit, timeBudgetMs, stoppedEarly: stopped },
  };
}

const key = (items: readonly CoverItem[]): string => items.map((i) => i.id).sort().join('|');

function lowerBoundFor(reqs: readonly string[], chosen: readonly CoverItem[], items: readonly CoverItem[], o: SolveOptions): number {
  let b = 0;
  for (const r of reqs) {
    const costs = items.filter((i) => i.covers.includes(r)).map((i) => i.editCost);
    if (costs.length) b = Math.max(b, Math.min(...costs));
  }
  return planCost(chosen, o) + b;
}

/** Exhaustive subset search. For testing small instances only. */
export function bruteForce(reqs: readonly string[], items: readonly CoverItem[], o: SolveOptions = {}): { cost: number; chosen: string[] } | null {
  if (items.length > 20) throw new RangeError('bruteForce is limited to 20 items');
  let best: { cost: number; chosen: string[] } | null = null;
  for (let mask = 0; mask < 1 << items.length; mask++) {
    const pick = items.filter((_, i) => mask & (1 << i));
    if (pick.some((a, i) => pick.slice(i + 1).some((b) => conflicts(a, b)))) continue;
    const cov = new Set(pick.flatMap((p) => p.covers));
    if (!reqs.every((r) => cov.has(r))) continue;
    const cost = planCost(pick, o);
    if (!best || cost < best.cost - 1e-12) best = { cost, chosen: pick.map((p) => p.id).sort() };
  }
  return best;
}
