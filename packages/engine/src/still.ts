/**
 * Recall from a still: someone pastes the screenshot legal sent them. Hash it the same way the media
 * helper hashes decoded frames, find the closest source frames (directly, or through a known render
 * and its timeline), and propose the run of source frames that look like the still. This is a lead
 * for a person to confirm, never proof: a perceptual match can be wrong and a miss proves nothing.
 */
import { CampaignIndex } from './graph.ts';
import { resolveFrame } from './exposure.ts';
import { hamming, informative } from './fingerprint.ts';
import { assetKey, editKey, type Campaign, type MediaReport } from './model.ts';
import type { Span } from './interval.ts';

/** A rectangle in pixel coordinates. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/**
 * 64-bit difference hash of an RGB or RGBA image, built like the media helper's luma dHash:
 * BT.601 luma, a 9x8 grid of box averages, bit = left cell darker than right cell. Luma scale and
 * offset do not change the bits, so limited-range and full-range sources hash alike.
 */
export function dhashPixels(data: ArrayLike<number>, width: number, height: number, channels: 3 | 4 = 4, crop?: Rect): string {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new RangeError('Image size must be whole positive numbers');
  if (data.length < width * height * channels) throw new RangeError('Pixel data is shorter than the stated image size');
  const r = crop ?? { x: 0, y: 0, w: width, h: height };
  if (r.w < 9 || r.h < 8 || r.x < 0 || r.y < 0 || r.x + r.w > width || r.y + r.h > height) throw new RangeError('Region too small or outside the image');
  const gw = 9, gh = 8;
  const cells = new Float64Array(gw * gh);
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      const x0 = r.x + Math.floor((gx * r.w) / gw), x1 = r.x + Math.floor(((gx + 1) * r.w) / gw);
      const y0 = r.y + Math.floor((gy * r.h) / gh), y1 = r.y + Math.floor(((gy + 1) * r.h) / gh);
      let s = 0;
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * channels;
          s += 0.299 * data[i]! + 0.587 * data[i + 1]! + 0.114 * data[i + 2]!;
        }
      cells[gy * gw + gx] = s / Math.max(1, (x1 - x0) * (y1 - y0));
    }
  let hex = '';
  for (let gy = 0; gy < gh; gy++) {
    let byte = 0;
    for (let gx = 0; gx < 8; gx++) byte = (byte << 1) | (cells[gy * gw + gx]! < cells[gy * gw + gx + 1]! ? 1 : 0);
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

export interface StillMatch {
  /** 'source': the still matched a camera file directly. 'render': it matched a delivered render, traced back through its timeline. */
  readonly via: 'source' | 'render';
  readonly fileName: string;
  /** Frame within the matched file. */
  readonly frame: number;
  readonly distance: number;
  /** Which region of the reference frame matched, when region hashes were used (for cropped stills). */
  readonly region?: string;
  /** Source frame the match corresponds to, when it could be traced. */
  readonly source?: { readonly asset: string; readonly frame: number };
  /** For render matches: the delivery timeline and output frame. */
  readonly output?: { readonly editKey: string; readonly frame: number };
}

export interface StillSearch {
  readonly hash: string;
  readonly informative: boolean;
  readonly matches: readonly StillMatch[];
  readonly maxDistance: number;
  readonly note: string;
}

/** Hashes to compare a still against for one frame: the whole frame, plus named regions when the report has them. */
function frameHashes(r: MediaReport, i: number): { hash: string; region?: string }[] {
  const out: { hash: string; region?: string }[] = [];
  const whole = r.dhash?.[i];
  if (whole) out.push({ hash: whole });
  const regions = r.regionDhash?.[i];
  if (regions && r.regions) regions.forEach((h, k) => out.push({ hash: h, region: r.regions![k]!.name }));
  return out;
}

/** Find frames in source media and known renders that look like the still. */
export function matchStill(c: Campaign, hash: string, o: { maxDistance?: number; regionMaxDistance?: number; limit?: number } = {}): StillSearch {
  const maxDistance = o.maxDistance ?? 10;
  // Crop regions carry less picture, so they must match more closely (docs/measurements/fingerprint.json).
  const regionMaxDistance = Math.min(maxDistance, o.regionMaxDistance ?? 5);
  const limit = o.limit ?? 12;
  const note = 'A perceptual match is a lead for a person to confirm. It is not proof, and no match does not prove absence.';
  if (!/^[0-9a-f]{16}$/.test(hash)) throw new RangeError('Expected a 16-hex-digit dHash');
  if (!informative(hash)) return { hash, informative: false, matches: [], maxDistance, note: 'The still is nearly flat (black, white or one colour), so it cannot be matched. ' + note };
  const ix = new CampaignIndex(c);
  const assetBySha = new Map(c.assets.filter((a) => a.sha256).map((a) => [a.sha256!, assetKey(a)]));
  const matches: StillMatch[] = [];
  for (const r of c.mediaReports) {
    if (!r.dhash) continue;
    const asset = assetBySha.get(r.sha256);
    const manifest = asset ? undefined : ix.manifestsBySha.get(r.sha256);
    if (!asset && !manifest) continue;
    for (let i = 0; i < r.dhash.length; i++) {
      let best: { distance: number; region?: string } | null = null;
      for (const h of frameHashes(r, i)) {
        if (!informative(h.hash)) continue;
        const d = hamming(hash, h.hash);
        if (d <= (h.region ? regionMaxDistance : maxDistance) && (!best || d < best.distance)) best = { distance: d, ...(h.region ? { region: h.region } : {}) };
      }
      if (!best) continue;
      if (asset) matches.push({ via: 'source', fileName: r.fileName, frame: i, ...best, source: { asset, frame: i } });
      else {
        const k = editKey(manifest!.edit);
        const t = resolveFrame(ix, k, i);
        matches.push({ via: 'render', fileName: r.fileName, frame: i, ...best, output: { editKey: k, frame: i }, ...(t.kind === 'asset' ? { source: { asset: t.asset, frame: t.frame } } : {}) });
      }
    }
  }
  matches.sort((a, b) => a.distance - b.distance || (a.via === b.via ? 0 : a.via === 'source' ? -1 : 1) || a.fileName.localeCompare(b.fileName) || a.frame - b.frame);
  return { hash, informative: true, matches: matches.slice(0, limit), maxDistance, note };
}

export interface StillProposal {
  readonly asset: { readonly id: string; readonly revision: number };
  /** Source frames that look like the still, contiguous around the best match. */
  readonly span: Span;
  readonly bestFrame: number;
  readonly threshold: number;
  readonly why: string;
}

/**
 * Propose a restriction span: the contiguous run of source frames around `frame` whose hash stays
 * within `threshold` of the still. Defaults to the best distance plus two bits.
 */
export function proposeFromStill(c: Campaign, hash: string, source: { asset: string; frame: number }, o: { threshold?: number } = {}): StillProposal {
  const a = c.assets.find((x) => assetKey(x) === source.asset);
  if (!a) throw new Error(`Source ${source.asset} is not in this campaign`);
  const r = c.mediaReports.find((m) => m.sha256 === a.sha256);
  if (!r?.dhash) throw new Error(`No frame hashes for ${source.asset}; run the media helper first`);
  if (!/^[0-9a-f]{16}$/.test(hash)) throw new RangeError('Expected a 16-hex-digit dHash');
  if (!Number.isInteger(source.frame) || source.frame < 0 || source.frame >= r.dhash.length) throw new RangeError(`Frame ${source.frame} is outside ${source.asset} (0–${r.dhash.length - 1})`);
  const dist = (i: number) => Math.min(...frameHashes(r, i).map((h) => hamming(hash, h.hash)));
  const threshold = o.threshold ?? Math.min(10, dist(source.frame) + 2);
  let start = source.frame, end = source.frame + 1;
  while (start > 0 && dist(start - 1) <= threshold) start--;
  while (end < r.dhash.length && dist(end) <= threshold) end++;
  return {
    asset: { id: a.id, revision: a.revision },
    span: { start, end },
    bestFrame: source.frame,
    threshold,
    why: `Source frames ${start}–${end - 1} of ${a.label} stay within ${threshold} bits of the still (best match frame ${source.frame}). Confirm the exact range against the picture.`,
  };
}
