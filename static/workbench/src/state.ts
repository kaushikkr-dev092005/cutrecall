import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analyzeCampaign, loadSample, campaignDigest, type Campaign, type CampaignAnalysis, type SampleBundle } from '@cutrecall/engine';
import { backend, type Out } from './backend.ts';

export const SAMPLES = [
  { file: 'racing', id: 'sample-livery-reveal', title: 'Race-car livery reveal', blurb: 'Four releases use Camera 07. An embargo covers frames 240–251 until 18:00 IST.' },
  { file: 'documentary', id: 'sample-harbour-lights', title: 'Harbour Lights documentary', blurb: 'An independent project at 23.976 fps whose rendered exports are re-cut into five campaigns.' },
] as const;

/** Plain guidance for each failure code a resolver can return. */
export function failureMessage(r: { error: string; code: string }): string {
  switch (r.code) {
    case 'conflict': return `${r.error} Reload to see the latest revision before saving again.`;
    case 'permission': return `${r.error} You do not have permission for this action. Ask a Jira administrator for access, then try again.`;
    case 'unavailable': return `${r.error} Jira could not be reached. Check your connection and try again.`;
    case 'internal': return `${r.error} Something went wrong on the server. Try again, and contact an administrator if it continues.`;
    default: return r.error;
  }
}

// One analysis per campaign object. A change is analysed before it is accepted, and the result is reused for display.
const analyses = new WeakMap<Campaign, CampaignAnalysis>();
function analyze(c: Campaign): CampaignAnalysis {
  let a = analyses.get(c);
  if (!a) {
    a = analyzeCampaign(c);
    analyses.set(c, a);
  }
  return a;
}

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

type PendingGraph = { campaign: Campaign; reference: string; decisionDigest: string; at: string };

export function useSession() {
  const [pendingGraph, setPendingGraph] = useState<PendingGraph | null>(null);
  const [saveNotice, setSaveNotice] = useState('');
  const [working, setWorking] = useState<Campaign | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [bundle, setBundle] = useState<SampleBundle | null>(null);
  const [undo, setUndo] = useState<{ c: Campaign; label: string; graph: PendingGraph | null }[]>([]);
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
      } else if (!r.ok) setError(failureMessage(r));
      if (active) setLoading(false);
    })();
    return () => { active = false; };
  }, []);

  const apply = useCallback(
    (f: (c: Campaign) => Campaign, label: string, review?: Omit<PendingGraph, 'campaign'>) => {
      if (!working) return false;
      if (latest.current !== working) {
        setError('The project changed during this operation. Review your changes and retry.');
        return false;
      }
      try {
        const next = f(working);
        // A change the analysis cannot handle is refused here instead of blanking the page after it is applied.
        try { analyze(next); } catch (e) { throw new Error(`That change could not be analysed and was not applied: ${(e as Error).message}`); }
        setUndo((u) => [...u.slice(-49), { c: working, label, graph: pendingGraph }]);
        if (review) setPendingGraph({ ...review, campaign: next });
        setSaveNotice('');
        setWorking(next);
        setLastAction(label);
        setError('');
        return true;
      } catch (e) {
        setError((e as Error).message);
        return false;
      }
    },
    [working, pendingGraph],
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
        if (!existing.ok) throw new Error(failureMessage(existing));
        target = existing.data;
        if (!target) {
          const initial = await backend.save(campaign, null, `load ${file}`);
          if (!initial.ok) {
            setConflict(initial.code === 'conflict');
            throw new Error(failureMessage(initial));
          }
          target = { campaign, ...initial.data };
        }
      }
      // Reset is a simulation. Only an explicitly reviewed save can replace a revision.
      setSaved(target);
      setPendingGraph(null);
      setSaveNotice('');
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

  const saveInFlight = useRef(false);
  const save = useCallback(async (): Promise<Out<{ revision: number }>> => {
    if (!working) return { ok: false, error: 'Nothing to save', code: 'user' };
    if (saveInFlight.current) return { ok: false, error: 'A save is already in progress.', code: 'user' };
    saveInFlight.current = true;
    setSaving(true);
    // Commit precisely what was previewed. Later edits remain on the working copy.
    const submitted = pendingGraph?.campaign ?? working;
    let r: Awaited<ReturnType<typeof backend.save>>;
    try {
      r = await backend.save(submitted, saved?.revision ?? null, lastAction || 'save',
        pendingGraph ? { reference: pendingGraph.reference, decisionDigest: pendingGraph.decisionDigest } : undefined);
    } catch (e) {
      r = { ok: false, error: (e as Error)?.message || 'The save could not be sent.', code: 'unavailable' };
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
    // The answer belongs to the project that was saved. Do not apply it to a different project opened since.
    if (latest.current?.id !== submitted.id) return r.ok ? { ok: true, data: { revision: r.data.revision } } : r;
    setConflict(!r.ok && r.code === 'conflict');
    if (r.ok) {
      // The server stamps new approvals with the signed-in account. Hold exactly the stored revision.
      const stored = r.data.approvals ? { ...submitted, approvals: r.data.approvals } : submitted;
      setSaved({ campaign: stored, revision: r.data.revision, digest: r.data.digest });
      if (stored !== submitted) setWorking((w) => (w === submitted ? stored : w));
      if (pendingGraph) {
        setPendingGraph(null);
        setUndo(u => u.filter(x => x.graph === pendingGraph).map(x => ({ ...x, graph: null })));
      }
      setSaveNotice([
        r.data.graphReadAt && `Saved r${r.data.revision} with Jira links checked at ${r.data.graphReadAt}.`,
        submitted !== working && 'Later edits are still unsaved. Review and save them separately.',
        r.data.clearance?.error && 'Release clearance did not sync. Retry from Release gate & intake.',
      ].filter(Boolean).join(' '));
      setError('');
    } else setError(failureMessage(r));
    return r.ok ? { ok: true, data: { revision: r.data.revision } } : r;
  }, [working, saved, lastAction, pendingGraph]);

  const [analysis, analysisError] = useMemo((): readonly [CampaignAnalysis | null, string] => {
    if (!working) return [null, ''];
    try {
      return [analyze(working), ''];
    } catch (e) {
      return [null, `This project could not be analysed: ${(e as Error).message}`];
    }
  }, [working]);
  const dirty = !!working && !!saved && campaignDigest(working) !== saved.digest;

  return {
    working,
    saved,
    bundle,
    analysis,
    dirty,
    loading,
    error: error || analysisError,
    setError,
    lastAction,
    apply,
    loadSampleFile,
    save,
    saving,
    conflict,
    pendingGraph,
    target: { campaignId: saved?.campaign.id, expectedRevision: saved?.revision, digest: saved?.digest },
    saveNotice,
    undoLast: () => {
      const last = undo[undo.length - 1];
      if (!last) return;
      setUndo(undo.slice(0, -1));
      setWorking(last.c);
      setPendingGraph(last.graph);
      setSaveNotice('');
      setError('');
      setLastAction(`Undid: ${last.label}`);
    },
    canUndo: undo.length > 0,
    undoLabel: undo[undo.length - 1]?.label,
    resetToSaved: () => {
      if (saved) {
        setWorking(saved.campaign);
        setPendingGraph(null);
        setSaveNotice('');
        setConflict(false);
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
