/** Shared helpers for browser tests that drive the workbench through a simulated Forge bridge. */
import { campaignDigest, loadSample, setRestrictionSpan, type Campaign } from '../packages/engine/src/index.ts';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

export function racing(): Campaign {
  return loadSample(JSON.parse(readFileSync('static/workbench/public/samples/racing.json', 'utf8'))).campaign;
}

export function savedState(campaign: Campaign = racing(), revision = 1) {
  return { campaign, revision, digest: campaignDigest(campaign) };
}

/** The racing campaign with the embargo extended by one frame, exactly as the +1 frame button builds it. */
export function plusOne(campaign: Campaign = racing()): Campaign {
  const r = campaign.restrictions[0]!;
  return setRestrictionSpan(campaign, r.id, r.span.start, r.span.end + 1);
}

export interface Rule {
  data?: unknown;
  fail?: { error: string; code: string };
  reject?: string;
  /** Resolve the bridge call with `undefined`, as a resolver that returned nothing would. */
  nothing?: boolean;
  delay?: number;
  /** Hold the call until `window.__release(functionKey)` runs. */
  gate?: boolean;
}

export interface BridgeConfig {
  context?: Record<string, unknown>;
  rules: Record<string, Rule | Rule[]>;
  rovo?: 'enabled' | 'disabled' | 'throws' | 'openFails';
}

/** Install `window.__bridge` before the page loads. Calls are recorded on `window.__calls`. */
export async function installBridge(page: Page, cfg: BridgeConfig) {
  await page.addInitScript((c) => {
    const w = window as unknown as Record<string, unknown>;
    const calls: { key: string; payload: unknown }[] = [];
    const resolvers: Record<string, () => void> = {};
    const seen: Record<string, number> = {};
    w['__calls'] = calls;
    w['__release'] = (key: string) => resolvers[key]?.();
    w['__bridge'] = { callBridge: async (method: string, request?: { functionKey?: string; payload?: unknown }) => {
      if (method === 'getContext') return c.context ?? { moduleKey: 'cutrecall-workbench', siteUrl: 'https://test.atlassian.net' };
      if (method === 'invoke') {
        const key = request!.functionKey!;
        calls.push({ key, payload: request!.payload });
        const entry = c.rules[key];
        if (!entry) throw new Error('Unexpected resolver call ' + key);
        const n = (seen[key] = (seen[key] ?? -1) + 1);
        const rule = Array.isArray(entry) ? entry[Math.min(n, entry.length - 1)]! : entry;
        if (rule.delay) await new Promise((r) => setTimeout(r, rule.delay));
        if (rule.gate) await new Promise<void>((r) => { resolvers[key] = r; });
        if (rule.reject) throw new Error(rule.reject);
        if (rule.nothing) return undefined;
        return rule.fail ? { ok: false, ...rule.fail } : { ok: true, data: rule.data };
      }
      if (method === 'isRovoEnabled') {
        if (c.rovo === 'throws') throw new Error('bridge down');
        return c.rovo !== 'disabled';
      }
      if (method === 'openRovo') {
        if (c.rovo === 'openFails') throw new Error('chat unavailable');
        sessionStorage.setItem('observed-chat', JSON.stringify(request));
        return true;
      }
      return {};
    } };
  }, cfg);
}

export async function calls(page: Page, key: string): Promise<number> {
  return page.evaluate((k) => ((window as unknown as { __calls: { key: string }[] }).__calls).filter((c) => c.key === k).length, key);
}

/** An OpenTimelineIO file with one video track of clips; each clip is `[name, target url or null]`. */
export function otioWithClips(name: string, clips: [string, string | null][]): string {
  const time = (value: number) => ({ OTIO_SCHEMA: 'RationalTime.1', value, rate: 24 });
  const range = (start: number, duration: number) => ({ OTIO_SCHEMA: 'TimeRange.1', start_time: time(start), duration: time(duration) });
  return JSON.stringify({
    OTIO_SCHEMA: 'Timeline.1', name,
    tracks: { OTIO_SCHEMA: 'Stack.1', children: [{ OTIO_SCHEMA: 'Track.1', kind: 'Video', children: clips.map(([clip, url]) => ({
      OTIO_SCHEMA: 'Clip.1', name: clip, source_range: range(245, 20),
      media_reference: url
        ? { OTIO_SCHEMA: 'ExternalReference.1', target_url: url, available_range: range(0, 336) }
        : { OTIO_SCHEMA: 'MissingReference.1' },
    })) }] },
  });
}

/** Elements whose right edge passes the viewport, outside an intentional scroll container. */
export async function overflowReport(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const limit = document.documentElement.clientWidth;
    const out: string[] = [];
    if (document.documentElement.scrollWidth > limit) out.push(`page scrolls: ${document.documentElement.scrollWidth} > ${limit}`);
    for (const el of Array.from(document.body.querySelectorAll<HTMLElement>('*'))) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height || getComputedStyle(el).visibility === 'hidden') continue;
      if (el.closest('.scroll-x, .tabs, .sr-only, pre, .rail')) continue;
      if (el.matches('.sr-only')) continue;
      if (box.right > limit + 1 || box.left < -1) out.push(`${el.tagName.toLowerCase()}.${el.className || ''} "${(el.textContent ?? '').trim().slice(0, 40)}" ${Math.round(box.left)}..${Math.round(box.right)}`);
      const style = getComputedStyle(el);
      if (el.matches('.tc, .time, td, th') && style.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) out.push(`clipped: "${(el.textContent ?? '').trim().slice(0, 40)}"`);
    }
    return out.slice(0, 8);
  });
}
