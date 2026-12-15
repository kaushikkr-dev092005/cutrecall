import type { CampaignIndex } from './graph.ts';
import { resolveFrame } from './exposure.ts';
import { editKey, type Delivery, type MediaReport, type ProvenanceManifest } from './model.ts';

export type VerificationState = 'missing' | 'unmatched' | 'stale' | 'decoded-mismatch' | 'hash-bound' | 'decoded-match';

export interface VerificationResult {
  readonly state: VerificationState;
  readonly ok: boolean;
  readonly label: string;
  readonly message: string;
  readonly evidence: readonly string[];
  readonly manifest?: ProvenanceManifest;
  /** For decoded comparisons: first mismatching output frames. */
  readonly mismatches?: readonly { readonly frame: number; readonly expected: string; readonly actual: string; readonly actualSource?: string }[];
  readonly framesCompared?: number;
}

const LABELS: Record<VerificationState, string> = {
  missing: 'No render attached',
  unmatched: 'Unmatched file',
  stale: 'Stale export',
  'decoded-mismatch': 'Decoded frames differ',
  'hash-bound': 'Hash-bound render',
  'decoded-match': 'Exact decoded match',
};

/** Index of decoded source frame hashes so any decoded frame can be traced back to a camera frame. */
export class FrameLocator {
  private readonly bySha = new Map<string, string>();
  constructor(reports: readonly MediaReport[], assetsBySha: ReadonlyMap<string, string>) {
    for (const r of reports) {
      const asset = assetsBySha.get(r.sha256);
      if (!asset) continue;
      r.frameHashes.forEach((h, i) => {
        if (!this.bySha.has(h)) this.bySha.set(h, `${asset}#${i}`);
      });
    }
  }
  locate(hash: string): string | undefined {
    return this.bySha.get(hash);
  }
}

/** Compare the attached render with the current timeline revision. */
export function verifyRender(ix: CampaignIndex, d: Delivery): VerificationResult {
  const binding = d.render;
  const currentKey = editKey(d.edit);
  if (!binding) return result('missing', 'No rendered file is attached to this delivery.', []);
  const sha = binding.artifactSha256;
  const manifest = ix.manifestsBySha.get(sha);
  const ev = [`file SHA-256 ${sha.slice(0, 16)}…${binding.fileName ? ` (${binding.fileName})` : ''}`];
  if (!manifest) return result('unmatched', 'This file matches no known render manifest, so nothing binds it to a timeline.', ev);
  ev.push(`manifest ${manifest.artifactId} says it was rendered from ${editKey(manifest.edit)}`);
  const current = ix.edit(currentKey);
  if (!current) return result('unmatched', `Current timeline ${currentKey} is not loaded.`, ev, manifest);
  if (editKey(manifest.edit) !== currentKey || manifest.edit.digest !== ix.digest(current)) {
    return result(
      'stale',
      `This file was rendered from ${editKey(manifest.edit)}, but the delivery now uses ${currentKey}. It is the old export.`,
      [...ev, `current timeline digest ${ix.digest(current).slice(0, 12)}, file was rendered from ${manifest.edit.digest.slice(0, 12)}`],
      manifest,
    );
  }
  const report = ix.campaign.mediaReports.find((r) => r.sha256 === sha);
  if (!report) {
    return result('hash-bound', 'Byte-identical to a known render of this exact timeline. Pixels were not decoded, so content is trusted from the manifest.', ev, manifest);
  }
  const cmp = compareDecoded(ix, currentKey, report);
  if (!cmp) return result('hash-bound', 'Byte-identical to a known render of this timeline. Source frame reports are missing, so decoded pixels could not be compared.', ev, manifest);
  ev.push(`decoded ${cmp.compared} frames under "${report.decodeContract}" with ${report.tool}`);
  if (cmp.mismatches.length)
    return { ...result('decoded-mismatch', `${cmp.mismatches.length} decoded frames differ from what the timeline predicts.`, ev, manifest), mismatches: cmp.mismatches.slice(0, 20), framesCompared: cmp.compared };
  return { ...result('decoded-match', `Every one of ${cmp.compared} decoded frames equals the frame the timeline predicts.`, ev, manifest), framesCompared: cmp.compared };
}

function result(state: VerificationState, message: string, evidence: string[], manifest?: ProvenanceManifest): VerificationResult {
  return { state, ok: state === 'hash-bound' || state === 'decoded-match', label: LABELS[state], message, evidence, ...(manifest ? { manifest } : {}) };
}

/** Expected decoded frame hash at each output frame, from source reports. Null where unknown. */
export function expectedFrameHashes(ix: CampaignIndex, k: string): (string | null)[] | null {
  const e = ix.edit(k);
  if (!e) return null;
  const byAsset = new Map<string, MediaReport>();
  for (const a of ix.campaign.assets) {
    const r = a.sha256 ? ix.campaign.mediaReports.find((m) => m.sha256 === a.sha256) : undefined;
    if (r) byAsset.set(`${a.id}@${a.revision}`, r);
  }
  const blank = ix.campaign.mediaReports.find((r) => r.blankFrameHash)?.blankFrameHash ?? null;
  const out: (string | null)[] = [];
  for (let f = 0; f < e.duration; f++) {
    const t = resolveFrame(ix, k, f);
    if (t.kind === 'gap') out.push(blank);
    else if (t.kind === 'asset') out.push(byAsset.get(t.asset)?.frameHashes[t.frame] ?? null);
    else out.push(null);
  }
  return out;
}

function compareDecoded(ix: CampaignIndex, k: string, report: MediaReport) {
  const expected = expectedFrameHashes(ix, k);
  if (!expected || expected.some((h) => h === null)) return null;
  const locator = locatorFor(ix);
  const mismatches: { frame: number; expected: string; actual: string; actualSource?: string }[] = [];
  const n = Math.max(expected.length, report.frameHashes.length);
  for (let f = 0; f < n; f++) {
    const exp = expected[f] ?? 'none';
    const act = report.frameHashes[f] ?? 'none';
    if (exp !== act) {
      const src = locator.locate(act);
      mismatches.push({ frame: f, expected: exp, actual: act, ...(src ? { actualSource: src } : {}) });
    }
  }
  return { compared: n, mismatches };
}

export function locatorFor(ix: CampaignIndex): FrameLocator {
  const assetsBySha = new Map<string, string>();
  for (const a of ix.campaign.assets) if (a.sha256) assetsBySha.set(a.sha256, `${a.id}@${a.revision}`);
  return new FrameLocator(ix.campaign.mediaReports, assetsBySha);
}

/**
 * Trace which source frames a decoded render actually contains, independent of any timeline.
 * Used to show that a stale file still carries restricted frames.
 */
export function decodedSourceSpans(ix: CampaignIndex, sha: string): { frame: number; source: string }[] {
  const report = ix.campaign.mediaReports.find((r) => r.sha256 === sha);
  if (!report) return [];
  const loc = locatorFor(ix);
  const out: { frame: number; source: string }[] = [];
  report.frameHashes.forEach((h, i) => {
    const s = loc.locate(h);
    if (s) out.push({ frame: i, source: s });
  });
  return out;
}
