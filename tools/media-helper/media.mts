/**
 * CutRecall local media helper. Runs on the operator's machine only; never inside Forge.
 * Decodes video with FFmpeg under a fixed contract and produces cutrecall.mediareport/1.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, resolve, sep } from 'node:path';

export const HELPER_VERSION = 'cutrecall-media-helper/0.1.0';
export const DECODE_CONTRACT = 'ffmpeg -map 0:v:0 -fps_mode passthrough -pix_fmt yuv420p -f rawvideo; per-frame SHA-256 truncated to 16 hex';

export function ffmpegPath(): string {
  const env = process.env['CUTRECALL_FFMPEG'];
  if (env) return env;
  const local = resolve(import.meta.dirname, '..', '..', '.tools', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (existsSync(local)) return local;
  return 'ffmpeg';
}

export function ffmpegVersion(): string {
  const r = spawnSync(ffmpegPath(), ['-version'], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error('FFmpeg not available. Set CUTRECALL_FFMPEG or put ffmpeg on PATH.');
  return r.stdout.split('\n')[0]!.trim();
}

/** Resolve a path inside root, rejecting traversal outside it. */
export function safeResolve(root: string, rel: string): string {
  const base = resolve(root);
  const p = resolve(base, rel);
  if (p !== base && !p.startsWith(base + sep)) throw new Error(`Path escapes root: ${rel}`);
  return p;
}

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

export function probeSize(path: string): { width: number; height: number } {
  const r = spawnSync(ffmpegPath(), ['-hide_banner', '-nostdin', '-i', path], { encoding: 'utf8' });
  const m = /Video: .*?(\d{2,5})x(\d{2,5})/.exec(r.stderr);
  if (!m) throw new Error(`Cannot read video size of ${path}`);
  return { width: Number(m[1]), height: Number(m[2]) };
}

export function decodeFrames(path: string): { width: number; height: number; frames: Buffer[] } {
  const { width, height } = probeSize(path);
  const r = spawnSync(ffmpegPath(), ['-loglevel', 'error', '-nostdin', '-i', path, '-map', '0:v:0', '-fps_mode', 'passthrough', '-pix_fmt', 'yuv420p', '-f', 'rawvideo', '-'], {
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (r.status !== 0) throw new Error(`FFmpeg failed on ${path}: ${r.stderr?.toString()}`);
  const n = (width * height * 3) / 2;
  const data = r.stdout as Buffer;
  if (data.length % n !== 0) throw new Error(`Decoded size ${data.length} is not a multiple of frame size ${n}`);
  const frames: Buffer[] = [];
  for (let off = 0; off < data.length; off += n) frames.push(data.subarray(off, off + n));
  return { width, height, frames };
}

export const frameHash = (f: Buffer): string => createHash('sha256').update(f).digest('hex').slice(0, 16);

/** 64-bit difference hash of the luma plane: 9x8 box-averaged grid, bit = left < right. */
export function dhash(f: Buffer, width: number, height: number): string {
  return dhashRect(f, width, 0, 0, width, height);
}

/** dHash of one rectangle of the luma plane (stride = frame width). */
export function dhashRect(f: Buffer, stride: number, rx: number, ry: number, width: number, height: number): string {
  const gw = 9, gh = 8;
  const cells = new Float64Array(gw * gh);
  for (let gy = 0; gy < gh; gy++)
    for (let gx = 0; gx < gw; gx++) {
      const x0 = rx + Math.floor((gx * width) / gw), x1 = rx + Math.floor(((gx + 1) * width) / gw);
      const y0 = ry + Math.floor((gy * height) / gh), y1 = ry + Math.floor(((gy + 1) * height) / gh);
      let s = 0;
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) s += f[y * stride + x]!;
      cells[gy * gw + gx] = s / Math.max(1, (x1 - x0) * (y1 - y0));
    }
  let bits = 0n;
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < 8; gx++) bits = (bits << 1n) | (cells[gy * gw + gx]! < cells[gy * gw + gx + 1]! ? 1n : 0n);
  return bits.toString(16).padStart(16, '0');
}

/**
 * Regions hashed per source frame so cropped deliveries and cropped stills still match: two centred
 * crops (10% and 20%), a centred square, and seventeen 9:16 vertical windows across the width.
 */
export function cropRegions(width: number, height: number): { name: string; x: number; y: number; w: number; h: number }[] {
  const vw = Math.min(1, (height * 9) / 16 / width);
  const sq = Math.min(1, height / width);
  const r3 = (n: number) => Math.round(n * 1000) / 1000;
  const out = [
    { name: 'centre 90%', x: 0.05, y: 0.05, w: 0.9, h: 0.9 },
    { name: 'centre 80%', x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
    { name: 'centre square', x: r3((1 - sq) / 2), y: 0, w: r3(sq), h: 1 },
  ];
  for (let k = 0; k <= 16; k++) out.push({ name: `vertical 9:16 at ${Math.round((k / 16) * 100)}%`, x: r3(((1 - vw) * k) / 16), y: 0, w: r3(vw), h: 1 });
  return out;
}

export function regionHashes(f: Buffer, width: number, height: number, regions: readonly { x: number; y: number; w: number; h: number }[]): string[] {
  return regions.map((r) => {
    const x = Math.round(r.x * width), y = Math.round(r.y * height);
    const w = Math.min(width - x, Math.round(r.w * width)), h = Math.min(height - y, Math.round(r.h * height));
    return dhashRect(f, width, x, y, w, h);
  });
}

export function blankFrame(width: number, height: number): Buffer {
  const y = Buffer.alloc(width * height, 16);
  const uv = Buffer.alloc((width * height) / 2, 128);
  return Buffer.concat([y, uv]);
}

export interface MediaReportOut {
  schema: 'cutrecall.mediareport/1';
  sha256: string;
  fileName: string;
  frames: number;
  width: number;
  height: number;
  decodeContract: string;
  tool: string;
  generatedAt: string;
  frameHashes: string[];
  dhash: string[];
  regions?: { name: string; x: number; y: number; w: number; h: number }[];
  regionDhash?: string[][];
  blankFrameHash: string;
}

/** With egions, also hash crop regions of every frame (for source media, so cropped uses can be found). */
export function mediaReport(path: string, generatedAt = new Date().toISOString(), o: { regions?: boolean } = {}): MediaReportOut {
  const { width, height, frames } = decodeFrames(path);
  const regions = o.regions ? cropRegions(width, height) : undefined;
  return {
    schema: 'cutrecall.mediareport/1',
    sha256: sha256File(path),
    fileName: basename(path),
    frames: frames.length,
    width,
    height,
    decodeContract: DECODE_CONTRACT,
    tool: `${HELPER_VERSION} with ${ffmpegVersion()}`,
    generatedAt,
    frameHashes: frames.map(frameHash),
    dhash: frames.map((f) => dhash(f, width, height)),
    ...(regions ? { regions, regionDhash: frames.map((f) => regionHashes(f, width, height, regions)) } : {}),
    blankFrameHash: frameHash(blankFrame(width, height)),
  };
}

/** Tile every frame into one JPEG viewing proxy. Proxies are labeled and never compared with originals. */
export function sprite(path: string, out: string, frames: number, cols = 16, w = 128, h = 72): { cols: number; rows: number; w: number; h: number } {
  const rows = Math.ceil(frames / cols);
  const r = spawnSync(ffmpegPath(), ['-loglevel', 'error', '-y', '-nostdin', '-i', path, '-vf', `scale=${w}:${h}:flags=area,tile=${cols}x${rows}`, '-frames:v', '1', '-q:v', '4', out], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`Sprite failed for ${path}: ${r.stderr}`);
  return { cols, rows, w, h };
}
