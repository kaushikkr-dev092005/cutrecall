import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analyzeCampaign, loadSample, campaignDigest, type Campaign, type CampaignAnalysis, type SampleBundle } from '@cutrecall/engine';
import { backend, type Out } from './backend.ts';

export const SAMPLES = [
  { file: 'racing', id: 'sample-livery-reveal', title: 'Race-car livery reveal', blurb: 'Four releases use Camera 07. An embargo covers frames 240–251 until 18:00 IST.' },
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
    p.catch(() => bundleCache.delete(file));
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
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const latest = useRef(working);
  latest.current = working;

  useEffect(() => {
    let active = true;
    (async () => {
      const r = await backend.getState();
      if (!active) return;
      if (r.ok && r.data) {
        setSaved(r.data);
        setWorking(r.data.campaign);
        const s = SAMPLES.find((x) => x.id === r.data!.campaign.id);
        if (s) {
          try {
            const b = await fetchBundle(s.file);
            if (active) setBundle(b);
          } catch {
            if (active) setError('Preview files unavailable. Reload the page to retry.');
          }
        }
      } else if (!r.ok) setError(r.error);
      if (active) setLoading(false);
    })();
    return () => { active = false; };
  }, []);

  const apply = useCallback(
    (f: (c: Campaign) => Campaign, label: string) => {
      if (!working) return false;
      if (latest.current !== working) {
        setError('The project changed during this operation. Review your changes and retry.');
        return false;
      }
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
    setError('');
    try {
      const b = await fetchBundle(file);
      const { campaign } = loadSample(b);
      const reset = saved?.campaign.id === campaign.id;
      let target = saved;
      if (!reset) {
        const existing = await backend.getState(campaign.id);
        if (!existing.ok) throw new Error(existing.error);
        target = existing.data;
        if (!target) {
          const initial = await backend.save(campaign, null, `load ${file}`);
          if (!initial.ok) {
            setConflict(initial.code === 'conflict');
            throw new Error(initial.error);
          }
          target = { campaign, ...initial.data };
        }
      }
      // Reset is a simulation. Only an explicitly reviewed save can replace a revision.
      setSaved(target);
      setWorking(reset ? campaign : target!.campaign);
      setBundle(b);
      setUndo([]);
      setConflict(false);
      setLastAction(`Loaded ${b.label}`);
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setLoading(false);
    }
  }, [saved]);

  useEffect(() => {
    if (!saving) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saving]);

  const save = useCallback(async (): Promise<Out<{ revision: number }>> => {
    if (!working) return { ok: false, error: 'Nothing to save', code: 'user' };
    setSaving(true);
    const r = await backend.save(working, saved?.revision ?? null, lastAction || 'save');
    setSaving(false);
    setConflict(!r.ok && r.code === 'conflict');
    if (r.ok) {
      setSaved({ campaign: working, revision: r.data.revision, digest: r.data.digest });
      setError('');
    } else setError(r.error);
    return r.ok ? { ok: true, data: { revision: r.data.revision } } : r;
  }, [working, saved, lastAction]);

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
    saving,
    conflict,
    undoLast: () => {
      const last = undo[undo.length - 1];
      if (!last) return;
      setUndo(undo.slice(0, -1));
      setWorking(last.c);
      setError('');
      setLastAction(`Undid: ${last.label}`);
    },
    canUndo: undo.length > 0,
    undoLabel: undo[undo.length - 1]?.label,
    resetToSaved: () => {
      if (saved) {
        setWorking(saved.campaign);
        setError('');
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
