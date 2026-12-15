import { useCallback, useEffect, useMemo, useState } from 'react';
import { analyzeCampaign, loadSample, campaignDigest, type Campaign, type CampaignAnalysis, type SampleBundle } from '@cutrecall/engine';
import { backend, type Out } from './backend.ts';

export const SAMPLES = [
  { file: 'racing', id: 'sample-livery-reveal', title: 'Race-car livery reveal', blurb: 'Four releases use Camera 07. An embargo covers frames 240â€“251 until 18:00 IST.' },
  { file: 'documentary', id: 'sample-harbour-lights', title: 'Harbour Lights documentary', blurb: 'An independent project at 23.976 fps whose rendered exports are re-cut into five campaigns.' },
] as const;

const bundleCache = new Map<string, Promise<SampleBundle>>();
export function fetchBundle(file: string): Promise<SampleBundle> {
  let p = bundleCache.get(file);
  if (!p) {
    p = fetch(`./samples/${file}.json`).then((r) => {
      if (!r.ok) throw new Error(`Sample ${file} unavailable (HTTP ${r.status})`);
      return r.json() as Promise<SampleBundle>;
    });
    bundleCache.set(file, p);
  }
  return p;
}

export interface Saved {
  readonly campaign: Campaign;
  readonly revision: number;
  readonly digest: string;
}

export function useSession() {
  const [working, setWorking] = useState<Campaign | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [bundle, setBundle] = useState<SampleBundle | null>(null);
  const [undo, setUndo] = useState<{ c: Campaign; label: string }[]>([]);
  const [lastAction, setLastAction] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (async () => {
      const r = await backend.getState();
      if (r.ok && r.data) {
        setSaved(r.data);
        setWorking(r.data.campaign);
        const s = SAMPLES.find((x) => x.id === r.data!.campaign.id);
        if (s) fetchBundle(s.file).then(setBundle).catch(() => undefined);
      } else if (!r.ok) setError(r.error);
      setLoading(false);
    })();
  }, []);

  const apply = useCallback(
    (f: (c: Campaign) => Campaign, label: string) => {
      if (!working) return false;
      try {
        const next = f(working);
        setUndo((u) => [...u.slice(-49), { c: working, label }]);
        setWorking(next);
        setLastAction(label);
        setError('');
        return true;
      } catch (e) {
        setError((e as Error).message);
        return false;
      }
    },
    [working],
  );

  const loadSampleFile = useCallback(async (file: string) => {
    setLoading(true);
    try {
      const b = await fetchBundle(file);
      const { campaign } = loadSample(b);
      setBundle(b);
      setUndo([]);
      setWorking(campaign);
      setLastAction(`Loaded ${b.label}`);
      setError('');
      // Loading never writes Jira. It saves the sample to app storage so the issue panel and Rovo can read it.
      const r = await backend.save(campaign, saved?.revision ?? null, `load ${file}`);
      if (r.ok) setSaved({ campaign, revision: r.data.revision, digest: r.data.digest });
      else if (r.code === 'conflict') {
        const cur = await backend.getState();
        if (cur.ok && cur.data) {
          const r2 = await backend.save(campaign, cur.data.revision, `load ${file}`);
          if (r2.ok) setSaved({ campaign, revision: r2.data.revision, digest: r2.data.digest });
        }
      } else setError(`Loaded locally, not saved: ${r.error}`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [saved]);

  const save = useCallback(async (): Promise<Out<{ revision: number }>> => {
    if (!working) return { ok: false, error: 'Nothing to save', code: 'user' };
    const r = await backend.save(working, saved?.revision ?? null, lastAction || 'save');
    if (r.ok) setSaved({ campaign: working, revision: r.data.revision, digest: r.data.digest });
    else setError(r.error);
    return r.ok ? { ok: true, data: { revision: r.data.revision } } : r;
  }, [working, saved, lastAction]);

  const reload = useCallback(async () => {
    const r = await backend.getState();
    if (r.ok && r.data) {
      setSaved(r.data);
      setWorking(r.data.campaign);
      setUndo([]);
    }
  }, []);

  const analysis: CampaignAnalysis | null = useMemo(() => (working ? analyzeCampaign(working) : null), [working]);
  const dirty = !!working && !!saved && campaignDigest(working) !== saved.digest;

  return {
    working,
    saved,
    bundle,
    analysis,
    dirty,
    loading,
    error,
    setError,
    lastAction,
    apply,
    loadSampleFile,
    save,
    reload,
    undoLast: () => {
      const last = undo[undo.length - 1];
      if (!last) return;
      setUndo(undo.slice(0, -1));
      setWorking(last.c);
      setLastAction(`Undid: ${last.label}`);
    },
    canUndo: undo.length > 0,
    undoLabel: undo[undo.length - 1]?.label,
    resetToSaved: () => {
      if (saved) {
        setWorking(saved.campaign);
        setUndo([]);
        setLastAction('Returned to saved state');
      }
    },
  };
}

export type SessionApi = ReturnType<typeof useSession>;

export interface Sprite {
  readonly url: string;
  readonly frames: number;
  readonly label: string;
}

export function assetSprite(b: SampleBundle | null, assetKey: string): Sprite | null {
  const a = b?.assets.find((x) => `${x.id}@${x.revision}` === assetKey);
  return a?.preview ? { url: `./samples/${a.preview}`, frames: a.frames, label: a.label } : null;
}

export function renderSprite(b: SampleBundle | null, sha: string | undefined): Sprite | null {
  const r = sha ? b?.renders.find((x) => x.sha256 === sha) : undefined;
  return r?.preview ? { url: `./samples/${r.preview}`, frames: r.frames, label: r.file } : null;
}
