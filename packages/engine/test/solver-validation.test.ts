import { describe, expect, it } from 'vitest';
import { bruteForce, greedy, planCost, planRepairs, solveCover, type CoverItem } from '../src/index.ts';
import { racing } from './helpers.ts';

const item = (id: string, covers: string[], editCost: number, extra: Partial<CoverItem> = {}): CoverItem => ({ id, covers, editCost, reExports: [], reviews: [], touches: [id], ...extra });

describe('solver rejects costs its bound cannot handle', () => {
  const negative = [item('a', ['r1'], 5), item('b', ['r2'], -10), item('c', ['r1', 'r2'], 1)];

  it('a negative edit cost is a RangeError, not a wrong "optimal"', () => {
    expect(() => solveCover(['r1', 'r2'], negative)).toThrow(RangeError);
    expect(() => solveCover(['r1', 'r2'], negative)).toThrow(/editCost.*"b"|"b".*editCost/);
  });

  it('every entry point validates', () => {
    expect(() => planCost(negative)).toThrow(RangeError);
    expect(() => greedy(['r1', 'r2'], negative)).toThrow(RangeError);
    expect(() => bruteForce(['r1', 'r2'], negative)).toThrow(RangeError);
    expect(() => solveCover(['r1'], negative, { method: 'greedy' })).toThrow(RangeError);
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1e-9])('rejects an edit cost of %s', (bad) => {
    expect(() => solveCover(['r1'], [item('a', ['r1'], bad)])).toThrow(RangeError);
  });

  it.each([
    ['reExportWeight', { reExportWeight: -1 }],
    ['reviewWeight', { reviewWeight: -0.5 }],
    ['reExportWeight', { reExportWeight: Number.NaN }],
    ['reviewWeight', { reviewWeight: Number.POSITIVE_INFINITY }],
  ] as const)('rejects a bad %s', (name, o) => {
    expect(() => solveCover(['r1'], [item('a', ['r1'], 1)], o)).toThrow(new RegExp(name));
  });

  it('zero and positive costs are accepted and still optimal', () => {
    const items = [item('a', ['r1'], 5), item('b', ['r2'], 0), item('c', ['r1', 'r2'], 3)];
    const r = solveCover(['r1', 'r2'], items);
    expect(r.status).toBe('optimal');
    expect(r.cost).toBe(3);
    expect(r.cost).toBe(bruteForce(['r1', 'r2'], items)!.cost);
  });
});

describe('planRepairs validates the merged cost model', () => {
  const c = racing().campaign;
  it('a negative override is rejected before solving', () => {
    expect(() => planRepairs(c, { costs: { slip: -5 } })).toThrow(RangeError);
    expect(() => planRepairs(c, { costs: { slip: -5 } })).toThrow(/slip/);
  });
  it('a non-finite override is rejected', () => {
    expect(() => planRepairs(c, { costs: { reExport: Number.NaN } })).toThrow(/reExport/);
    expect(() => planRepairs(c, { costs: { review: Number.POSITIVE_INFINITY } })).toThrow(/review/);
    expect(() => planRepairs(c, { costs: { trim: undefined as unknown as number } })).toThrow(/trim/);
  });
  it('a bad cost inherited from the campaign is rejected too', () => {
    expect(() => planRepairs({ ...c, costModel: { ...c.costModel, substitute: -1 } })).toThrow(/substitute/);
  });
  it('the default model still plans', () => {
    expect(planRepairs(c).solve.status).toMatch(/optimal|best-found/);
  });
});

describe('inputDigest follows the inputs', () => {
  const c = racing().campaign;
  it('is stable for equal inputs and changes with the campaign or the options', () => {
    const a = planRepairs(c).inputDigest;
    expect(planRepairs(c).inputDigest).toBe(a);
    expect(planRepairs(c, { mode: 'allow-rescheduling' }).inputDigest).not.toBe(a);
    expect(planRepairs(c, { costs: { slip: 4 } }).inputDigest).not.toBe(a);
    expect(planRepairs({ ...c, label: `${c.label} edited` }).inputDigest).not.toBe(a);
  });
});
