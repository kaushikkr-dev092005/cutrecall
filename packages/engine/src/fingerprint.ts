/**
 * Perceptual search: find where restricted source frames appear in a rendered file using 64-bit
 * difference hashes, then align matches temporally. This is evidence for review, never proof of
 * absence: a negative search cannot establish that frames are missing.
 */

const POP = new Uint8Array(256).map((_, i) => {
  let n = 0;
  for (let x = i; x; x >>= 1) n += x & 1;
  return n;
});

export function hamming(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < 16; i += 2) d += POP[parseInt(a.slice(i, i + 2), 16) ^ parseInt(b.slice(i, i + 2), 16)]!;
  return d;
}

/** Near-uniform frames (black leaders, flat colour) hash to almost all zeros and match anything flat. */
export function informative(h: string, minBits = 4): boolean {
  let n = 0;
  for (let i = 0; i < 16; i += 2) n += POP[parseInt(h.slice(i, i + 2), 16)]!;
  return n >= minBits && n <= 64 - minBits;
}

export interface AlignedRun {
  readonly target: { readonly start: number; readonly end: number };
  readonly query: { readonly start: number; readonly end: number };
  readonly direction: 'forward' | 'reverse' | 'hold';
  readonly frames: number;
  readonly meanDistance: number;
  readonly confidence: 'aligned' | 'weak';
}

export interface AlignResult {
  readonly runs: readonly AlignedRun[];
  readonly skippedQueryFrames: number;
  readonly comparisons: number;
  readonly thresholds: { readonly maxDistance: number; readonly minRun: number; readonly regionMaxDistance: number };
  readonly note: string;
}

/**
 * For every target frame, find query frames within maxDistance. Group matches by constant offset
 * (forward), constant sum (reverse) or a constant query frame (freeze/hold), and merge consecutive
 * target frames into runs. Runs shorter than minRun are reported as weak.
 */
export function alignSequences(query: readonly (string | readonly string[])[], target: readonly string[], o: { maxDistance?: number; regionMaxDistance?: number; minRun?: number } = {}): AlignResult {
  const maxDistance = o.maxDistance ?? 8; // measured best on docs/measurements/fingerprint.json
  // Crop-region hashes carry less picture, so they must match more closely (also measured there).
  const regionMaxDistance = Math.min(maxDistance, o.regionMaxDistance ?? 5);
  const minRun = o.minRun ?? 3;
  // A query frame is its whole-frame hash, optionally followed by crop-region hashes; the closest one counts.
  const usable = query
    .map((h, i) => [(typeof h === 'string' ? [h] : h).map((x, k) => [x, k === 0 ? maxDistance : regionMaxDistance] as const).filter(([x]) => informative(x)), i] as const)
    .filter(([hs]) => hs.length > 0);
  const matches: { t: number; q: number; d: number }[] = [];
  let comparisons = 0;
  target.forEach((th, t) => {
    if (!informative(th)) return;
    for (const [qhs, q] of usable) {
      comparisons += qhs.length;
      let d = Infinity;
      for (const [qh, limit] of qhs) {
        const x = hamming(qh, th);
        if (x <= limit && x < d) d = x;
      }
      if (d <= maxDistance) matches.push({ t, q, d });
    }
  });
  const runs: AlignedRun[] = [];
  const group = (key: (m: { t: number; q: number }) => number, direction: AlignedRun['direction']) => {
    const by = new Map<number, { t: number; q: number; d: number }[]>();
    for (const m of matches) {
      const k = key(m);
      const list = by.get(k) ?? [];
      list.push(m);
      by.set(k, list);
    }
    for (const list of by.values()) {
      const best = new Map<number, { t: number; q: number; d: number }>();
      for (const m of list) if (!best.has(m.t) || best.get(m.t)!.d > m.d) best.set(m.t, m);
      const ts = [...best.keys()].sort((a, b) => a - b);
      let i = 0;
      while (i < ts.length) {
        let j = i;
        while (j + 1 < ts.length && ts[j + 1] === ts[j]! + 1) j++;
        const seg = ts.slice(i, j + 1).map((t) => best.get(t)!);
        const qs = seg.map((m) => m.q);
        if (direction !== 'hold' || seg.length >= minRun)
          runs.push({
            target: { start: ts[i]!, end: ts[j]! + 1 },
            query: { start: Math.min(...qs), end: Math.max(...qs) + 1 },
            direction,
            frames: seg.length,
            meanDistance: Math.round((seg.reduce((n, m) => n + m.d, 0) / seg.length) * 100) / 100,
            confidence: seg.length >= minRun ? 'aligned' : 'weak',
          });
        i = j + 1;
      }
    }
  };
  group((m) => m.t - m.q, 'forward');
  group((m) => m.t + m.q, 'reverse');
  group((m) => m.q, 'hold');
  // Keep the longest explanation for each target frame; drop runs fully covered by a longer one.
  runs.sort((a, b) => b.frames - a.frames || a.meanDistance - b.meanDistance);
  const kept: AlignedRun[] = [];
  for (const r of runs) {
    const covered = kept.some((k) => k.target.start <= r.target.start && k.target.end >= r.target.end);
    if (!covered) kept.push(r);
  }
  kept.sort((a, b) => a.target.start - b.target.start);
  return {
    runs: kept,
    skippedQueryFrames: query.length - usable.length,
    comparisons,
    thresholds: { maxDistance, minRun, regionMaxDistance },
    note: 'Perceptual matches need human review. A negative result does not prove absence; near-uniform frames are skipped.',
  };
}
