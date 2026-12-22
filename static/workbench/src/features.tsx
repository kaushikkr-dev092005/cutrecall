/**
 * Workbench surfaces for the release gate, embargo intake, recall from a still, the as-of clock,
 * safety margins and corrected-timeline export. Kept in one module so the core views stay small.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  analyzeCampaign,
  applyDraft,
  assetKey,
  deliveryMargins,
  dhashPixels,
  draftRestriction,
  editKey,
  exportOtio,
  inclusiveLabel,
  localToInstant,
  matchStill,
  previewGate,
  proposeFromStill,
  setAsOf,
  setRestrictionSpan,
  toIsoInZone,
  wallTime,
  parseInstant,
  type Campaign,
  type CampaignAnalysis,
  type DeliveryAnalysis,
  type RepairPlan,
  type Restriction,
  type RestrictionDraft,
  type StillMatch,
  type StillSearch,
} from '@cutrecall/engine';
import { backend, download } from './backend.ts';
import { assetSprite, failureMessage, type SessionApi } from './state.ts';
import { Modal } from './Library.tsx';
import { FrameView, when } from './views.tsx';
import { PolicySource } from './PolicySource.tsx';
import './features.css';

type S = SessionApi;

/* ------------------------------------------------------------------ as-of clock */

/** Planning mode (nothing published yet) or a clock time; published deliveries are checked at that time. */
export function AsOfControl({ s }: { s: S }) {
  const c = s.working!;
  const zone = c.zone;
  const local = c.asOf ? wallTime(parseInstant(c.asOf), zone) : null;
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? (local ? `${local.date}T${local.time.slice(0, 5)}` : '');
  const commit = (v: string) => {
    setDraft(null);
    if (!v) return s.apply((x) => setAsOf(x, null), 'As of: planning mode');
    const [date, time] = v.split('T');
    const r = localToInstant(date!, time!.slice(0, 5), zone);
    if (r.kind !== 'ok') return s.setError(r.kind === 'ambiguous' ? `${v} happens twice in ${zone}; pick a time outside the clock change.` : r.message);
    s.apply((x) => setAsOf(x, toIsoInZone(r.instant, zone)), `As of ${date} ${time!.slice(0, 5)} ${zone}`);
  };
  return (
    <div className="control small" data-testid="as-of">
      <span className="muted">As of</span>
      <input type="datetime-local" aria-label={`As-of time in ${zone}`} value={value} onChange={(e) => setDraft(e.target.value)} onBlur={() => draft !== null && commit(draft)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} data-testid="as-of-input" />
      <span className="muted">{zone}</span>
      {c.asOf ? (
        <button className="btn subtle" onClick={() => commit('')} data-testid="as-of-clear" title="Treat every delivery as not yet published">Planning mode</button>
      ) : (
        <button className="btn subtle" onClick={() => s.apply((x) => setAsOf(x, toIsoInZone(Date.now(), zone)), 'As of now')} data-testid="as-of-now" title="Deliveries whose publish time has passed are treated as live">Now</button>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ safety margin */

/** One line under each clear delivery: how far it is from a hold. */
export function MarginLine({ a, d }: { a: CampaignAnalysis; d: DeliveryAnalysis }) {
  const ms = useMemo(() => (d.violations.length || d.published ? [] : deliveryMargins(a.index, d.delivery)), [a, d]);
  const m = ms.find((x) => x.frames || x.minutes) ?? ms[0];
  if (!m) return null;
  const tight = (m.frames && m.frames.value <= 2) || (m.minutes && m.minutes.value <= 30);
  return (
    <span className={`small margin ${tight ? 'tight' : ''}`} data-testid={`margin-${d.delivery.id}`} title={ms.map((x) => `${x.restrictionLabel}: ${x.summary}`).join('\n')}>
      {m.frames && !m.overlapping ? `${m.frames.value} frame${m.frames.value === 1 ? '' : 's'} of margin (next: source ${m.frames.nextFrame})` : ''}
      {m.frames && !m.overlapping && m.minutes ? ' · ' : ''}
      {m.minutes ? (m.minutes.relation === 'after-lift' ? `${m.minutes.value} min after the lift` : `${m.minutes.value} min before it starts`) : ''}
      {!m.frames && !m.minutes ? 'restricted source used, out of reach' : ''}
    </span>
  );
}

/* ------------------------------------------------------------------ corrected timeline export */

/** Delivery timelines a repair plan changes, one entry per derived edit revision. */
export function correctedTimelines(plan: RepairPlan): { editKey: string; deliveryIds: string[]; labels: string[] }[] {
  const after = plan.after?.campaign;
  if (!after) return [];
  const derived = new Set(after.edits.filter((e) => e.origin === 'derived').map(editKey));
  const out = new Map<string, { editKey: string; deliveryIds: string[]; labels: string[] }>();
  for (const d of after.deliveries) {
    const k = editKey(d.edit);
    if (!derived.has(k)) continue;
    const x = out.get(k) ?? { editKey: k, deliveryIds: [], labels: [] };
    x.deliveryIds.push(d.id);
    x.labels.push(d.label);
    out.set(k, x);
  }
  return [...out.values()];
}

/** Download one corrected timeline as OTIO. */
export function downloadCorrected(plan: RepairPlan, k: string): { fileName: string; warnings: readonly string[] } {
  const ex = exportOtio(plan.after!.campaign, k);
  download(ex.fileName, ex.text, 'application/json');
  return { fileName: ex.fileName, warnings: ex.warnings };
}

/* ------------------------------------------------------------------ recall from a still */

async function hashImage(blob: Blob): Promise<{ hash: string; url: string; size: string }> {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, 640 / Math.max(bmp.width, bmp.height));
  const w = Math.max(9, Math.round(bmp.width * scale)), h = Math.max(8, Math.round(bmp.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0, w, h);
  const data = g.getImageData(0, 0, w, h).data;
  return { hash: dhashPixels(data, w, h, 4), url: URL.createObjectURL(blob), size: `${bmp.width}×${bmp.height}` };
}

const SAMPLE_STILLS = [
  { file: 'racing/still-legal-screenshot.jpg', label: 'Screenshot from legal' },
  { file: 'racing/still-vertical-short.jpg', label: 'Grab from a vertical short' },
];

export function StillRecall({ s, close }: { s: S; close: () => void }) {
  const c = s.working!;
  const [still, setStill] = useState<{ hash: string; url: string; size: string; name: string } | null>(null);
  const [search, setSearch] = useState<StillSearch | null>(null);
  const [pick, setPick] = useState<StillMatch | null>(null);
  const [span, setSpan] = useState<{ start: number; end: number } | null>(null);
  const [err, setErr] = useState('');
  const load = async (blob: Blob, name: string) => {
    setErr('');
    setPick(null);
    try {
      const h = await hashImage(blob);
      setStill({ ...h, name });
      const res = matchStill(c, h.hash);
      setSearch(res);
      const first = res.matches.find((m) => m.source);
      if (first) choose(first, h.hash);
    } catch (e) {
      setErr(`Could not read that image: ${(e as Error).message}`);
    }
  };
  const choose = (m: StillMatch, hash = still?.hash) => {
    setPick(m);
    if (m.source && hash) setSpan(proposeFromStill(c, hash, m.source).span);
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      const f = item?.getAsFile();
      if (f) void load(f, 'pasted image');
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  });
  const asset = pick?.source ? c.assets.find((a) => assetKey(a) === pick.source!.asset) : undefined;
  const existing = asset ? c.restrictions.find((r) => assetKey(r.asset) === assetKey(asset)) : undefined;
  const apply = () => {
    if (!asset || !span) return;
    const ok = s.apply((x) => {
      if (existing) return setRestrictionSpan(x, existing.id, span.start, span.end);
      const r: Restriction = { id: `still-${still!.hash.slice(0, 8)}`, revision: 1, label: `${asset.label.split(' · ')[0]} restriction (from a still)`, asset: { id: asset.id, revision: asset.revision }, span, reason: 'Matched from a pasted still; confirm the source and frames.', authority: 'unconfirmed', evidence: { kind: 'document', ref: `still dHash ${still!.hash}`, excerpt: still!.name } };
      return { ...x, restrictions: [...x.restrictions, r] };
    }, `Restriction from a still: ${asset.id} ${inclusiveLabel(span)}`);
    if (ok) close();
  };
  return (
    <Modal title="Recall from a still" close={close} className="wide" testId="still-dialog">
      <div className="sheet">
        <p className="small muted">Paste the screenshot you were sent (Ctrl+V), or choose a file. It is hashed in this browser and never uploaded. A match is a lead to confirm by eye, not proof.</p>
        <div className="row">
          <input type="file" accept="image/*" aria-label="Choose a still image" data-testid="still-file" onChange={(e) => e.target.files?.[0] && load(e.target.files[0], e.target.files[0].name)} />
          {c.id === 'sample-livery-reveal' && SAMPLE_STILLS.map((x) => (
            <button key={x.file} className="btn subtle" data-testid={`still-sample-${x.file.includes('vertical') ? 'vertical' : 'legal'}`} onClick={async () => {
              setErr('');
              try {
                const r = await fetch(`./samples/${x.file}`);
                if (r.ok) void load(await r.blob(), x.label); else setErr(`Sample still unavailable (HTTP ${r.status})`);
              } catch (e) {
                setErr(`Sample still unavailable: ${(e as Error).message}`);
              }
            }}>{x.label}</button>
          ))}
        </div>
        {err && <div className="banner hold small" role="alert">{err}</div>}
        {still && search && (
          <div className="still-grid">
            <figure style={{ margin: 0 }}>
              <img src={still.url} alt="The still you supplied" className="still-img" />
              <figcaption className="small muted">{still.name} · {still.size} · dHash <span className="tc">{still.hash}</span></figcaption>
            </figure>
            <div>
              {!search.informative && <div className="banner warn small">{search.note}</div>}
              {search.informative && !search.matches.length && <div className="banner warn small" data-testid="still-none">No frame within {search.maxDistance} bits. {search.note}</div>}
              <ul className="plain small" data-testid="still-matches">
                {search.matches.slice(0, 6).map((m, i) => (
                  <li key={i}>
                    <button className={`btn subtle ${pick === m ? 'on' : ''}`} onClick={() => choose(m)} aria-pressed={pick === m}>
                      {m.source ? `${m.source.asset} frame ${m.source.frame}` : `${m.fileName} frame ${m.frame}`} · {m.distance} bits{m.region ? ` · ${m.region}` : ''}{m.via === 'render' ? ` · via ${m.fileName} output ${m.frame}` : ''}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
        {pick?.source && asset && span && (
          <div className="card" data-testid="still-proposal">
            <div className="grid2">
              <FrameView sprite={assetSprite(s.bundle, pick.source.asset)} frame={pick.source.frame} label={asset.label} sub={`best match, ${pick.distance} bits from the still`} />
              <div>
                <strong>Proposed restriction</strong>
                <p className="small">Source frames of {asset.label} that look like the still. Widen or narrow before using it.</p>
                <label className="small">frames <input type="number" aria-label="First frame" value={span.start} min={0} onChange={(e) => setSpan({ start: Number(e.target.value), end: Math.max(Number(e.target.value) + 1, span.end) })} /></label>{' '}
                <label className="small">to <input type="number" aria-label="Last frame (inclusive)" value={span.end - 1} min={span.start} onChange={(e) => setSpan({ start: span.start, end: Number(e.target.value) + 1 })} data-testid="still-end" /></label>
                <p className="small muted">{existing ? `Replaces the frames of "${existing.label}" (${inclusiveLabel(existing.span)}); its time window stays.` : 'A new restriction with no lift time: it applies to every publication until you set one.'}</p>
                <button className="btn primary" onClick={apply} data-testid="still-apply">Trace this restriction</button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ release gate + intake */

interface StoredDraft {
  draft: RestrictionDraft;
  createdAt: string;
  createdBy: string;
  via: 'rovo' | 'workbench';
  state: 'pending' | 'applied' | 'dismissed';
}

const PENDING_KEY = 'cutrecall.confirmedDraft';

export function ReleasePanel({ s, a }: { s: S; a: CampaignAnalysis }) {
  const c = s.working!;
  const local = backend.kind === 'local';
  const nowIso = c.asOf ?? new Date().toISOString();
  const rows = useMemo(
    () =>
      a.deliveries.map((d) => {
        const planned = previewGate(c, d.delivery.publishAt, a).find((l) => l.deliveryId === d.delivery.id)!;
        const now = previewGate(c, nowIso, a).find((l) => l.deliveryId === d.delivery.id)!;
        return { d, planned, now };
      }),
    [a, c, nowIso],
  );
  const [sync, setSync] = useState<{ revision?: number; updated: { key: string; value: string }[]; skipped: { key: string; why: string }[]; error?: string } | null>(null);
  const [busy, setBusy] = useState('');
  const syncing = useRef(false);
  // A result belongs to the revision it was requested for.
  const syncShown = sync && sync.revision === s.saved?.revision ? sync : null;
  return (
    <div className="panel" data-testid="release-panel">
      <div className="card">
        <h2 style={{ marginTop: 0 }}>Release gate</h2>
        <p className="small">
          The <strong>CutRecall release gate</strong> is a Jira workflow validator. Add it to the transition into your published status and Jira refuses that move while a linked delivery is on hold, needs a takedown or review, has a stale or missing export, or awaits approval. The refusal names the exact frames and the lift time. The <strong>Release clearance</strong> field shows the same status on boards and in JQL.
        </p>
        <table className="gate small" data-testid="gate-table">
          <thead><tr><th>Delivery</th><th>Jira</th><th>Clearance</th><th>At its planned time</th><th>If moved to Published {c.asOf ? 'at the as-of time' : 'now'}</th></tr></thead>
          <tbody>
            {rows.map(({ d, planned, now }) => (
              <tr key={d.delivery.id} data-testid={`gate-${d.delivery.id}`}>
                <td><strong>{d.delivery.label}</strong><div className="muted">{when(d.delivery.publishAt, d.delivery.zone).local}</div></td>
                <td>{d.delivery.jira?.key ?? <span className="muted">not linked</span>}{d.delivery.jira?.source === 'manual' && <small> manual link</small>}</td>
                <td><span className={`pill ${planned.blocks ? 'failed' : 'verified'}`}>{planned.clearance}</span></td>
                <td>{planned.blocks ? <span className="refuse">Refused. {planned.reason}</span> : 'Allowed'}</td>
                <td>{now.blocks ? <span className="refuse">Refused. {now.reason}</span> : 'Allowed'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 8 }}>
          <button className="btn" disabled={local || !!busy || s.dirty} data-testid="sync-clearance" onClick={async () => {
            if (syncing.current) return;
            syncing.current = true;
            const revision = s.saved?.revision;
            setBusy('sync');
            setSync(null);
            try {
              const r = await backend.call<{ updated: { key: string; value: string }[]; skipped: { key: string; why: string }[] }>('syncClearance', { campaignId: c.id, revision, digest: s.saved?.digest });
              setSync(r.ok ? { ...r.data, revision } : { revision, updated: [], skipped: [], error: failureMessage(r) });
            } finally {
              syncing.current = false;
              setBusy('');
            }
          }}>Update Release clearance in Jira</button>
          {s.dirty && <span className="small muted">Save first: Jira shows the saved revision.</span>}
          {local && <span className="small muted">Connect CutRecall in Jira to write the field. Saving also updates it.</span>}
        </div>
        {busy === 'sync' && <p className="small" role="status">Updating Release clearance…</p>}
        {syncShown && <div className={`banner ${syncShown.error ? 'hold' : 'ok'} small`} role={syncShown.error ? 'alert' : 'status'} data-testid="sync-result">{syncShown.error ?? `${syncShown.updated.map((u) => `${u.key}: ${u.value}`).join(', ') || 'No linked work items'}${syncShown.skipped.length ? `; skipped ${syncShown.skipped.map((x) => `${x.key} (${x.why})`).join(', ')}` : ''}`}</div>}
        <details className="small" style={{ marginTop: 8 }}>
          <summary>Switch the gate on in Jira</summary>
          <ol>
            <li>Open your space → Space settings → Workflows, and edit the workflow in the <strong>new workflow editor</strong>. The gate is a function validator, which Jira only lets you add there. Team-managed spaces always use it; in a company-managed project, switch to the new editor first.</li>
            <li>Select the transition into your Published status, keeping Done separate → Rules → Add rule → <em>Validate details</em> → <strong>CutRecall release gate</strong>. Save the workflow.</li>
            <li>Add the <strong>Release clearance</strong> field to the work type's fields so it shows on the work item and the board.</li>
            <li>Link each delivery's work item (Teamwork Graph or a mapping), then try moving a held one to Published.</li>
          </ol>
        </details>
      </div>
      <Intake s={s} />
      <PolicySource s={s} />
    </div>
  );
}

function Intake({ s }: { s: S }) {
  const c = s.working!;
  const local = backend.kind === 'local';
  const [text, setText] = useState('');
  const [issueKey, setIssueKey] = useState('');
  const [drafts, setDrafts] = useState<StoredDraft[]>([]);
  const [review, setReview] = useState<StoredDraft | null>(null);
  const [err, setErr] = useState('');
  const [reading, setReading] = useState(false);
  // Only the newest request for the current project may update the list.
  const requests = useRef(0);
  const active = useRef(c.id);
  active.current = c.id;
  const refresh = async () => {
    if (local) return;
    const request = ++requests.current;
    const r = await backend.call<StoredDraft[]>('listDrafts', s.target);
    if (request !== requests.current) return;
    if (r.ok) setDrafts(r.data);
    else { setDrafts([]); setErr(failureMessage(r)); }
  };
  useEffect(() => {
    setReview(null);
    setDrafts([]);
    void refresh();
  }, [c.id, s.saved?.revision]);
  // After a save, mark the confirmed draft as applied on the server.
  const savedRev = s.saved?.revision;
  const seen = useRef(savedRev);
  useEffect(() => {
    if (seen.current === savedRev) return;
    seen.current = savedRev;
    let id: string | null = null;
    try { id = sessionStorage.getItem(PENDING_KEY + c.id); } catch { /* optional */ }
    if (!id || local || s.dirty) return;
    try { sessionStorage.removeItem(PENDING_KEY + c.id); } catch { /* optional */ }
    void backend.call<StoredDraft[]>('setDraftState', { ...s.target, id, state: 'applied' }).then((r) => r.ok && setDrafts(r.data));
  }, [savedRev]);
  const pending = drafts.filter((d) => d.state === 'pending');
  return (
    <div className="card" data-testid="intake">
      <h2 style={{ marginTop: 0 }}>Embargo intake</h2>
      <p className="small">Turn the message legal or the sponsor sent into a restriction. CutRecall drafts it and lists every assumption; nothing changes until you confirm the draft here and save. The Rovo agent can draft from a work item's comments too.</p>
      <label className="small" htmlFor="intake-text">Instruction</label>
      <textarea id="intake-text" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="hold Cam 07 frames 240-252 until 6 pm IST" data-testid="intake-text" />
      <div className="row" style={{ marginTop: 6 }}>
        <button className="btn primary" disabled={!text.trim()} data-testid="intake-draft" onClick={() => {
          setErr('');
          try {
            setReview({ draft: draftRestriction(c, { text }, { now: new Date().toISOString() }), createdAt: new Date().toISOString(), createdBy: 'you', via: 'workbench', state: 'pending' });
          } catch (e) {
            setErr(`This instruction could not be read: ${(e as Error).message}`);
          }
        }}>Draft restriction</button>
        <span className="muted small">or read the newest comments on</span>
        <input type="text" aria-label="Work item key to read" placeholder="KAN-4" value={issueKey} onChange={(e) => setIssueKey(e.target.value.toUpperCase())} style={{ width: 90 }} />
        <button className="btn" disabled={local || !issueKey || reading} onClick={async () => {
          setErr('');
          setReading(true);
          const project = c.id;
          try {
            const r = await backend.call<StoredDraft>('draftFromMessage', { ...s.target, issueKey });
            if (project !== active.current) return;
            if (r.ok) { setReview(r.data); void refresh(); } else setErr(failureMessage(r));
          } finally {
            setReading(false);
          }
        }}>Read comments</button>
      </div>
      {local && <p className="small muted">Reading Jira comments and Rovo drafts needs the installed app; pasted text works here.</p>}
      {err && <div className="banner hold small" role="alert">{err}</div>}
      {reading && <p className="small" role="status">Reading comments…</p>}
      {pending.length > 0 && (
        <div style={{ marginTop: 8 }} data-testid="drafts">
          <strong className="small">Drafts waiting for you</strong>
          <ul className="plain small">
            {pending.map((d) => (
              <li key={d.draft.id} className="row">
                <span className="grow">{d.via === 'rovo' ? 'Rovo' : 'Workbench'} · {d.draft.source.issueKey ?? 'pasted'} · “{d.draft.source.text.slice(0, 80)}”{d.draft.questions.length ? ` · ${d.draft.questions.length} question${d.draft.questions.length === 1 ? '' : 's'}` : ''}</span>
                <button className="btn subtle" onClick={() => setReview(d)}>Review</button>
                <button className="btn subtle" onClick={async () => { const r = await backend.call<StoredDraft[]>('setDraftState', { ...s.target, id: d.draft.id, state: 'dismissed' }); if (r.ok) setDrafts(r.data); else setErr(failureMessage(r)); }}>Dismiss</button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {review && <DraftReview s={s} stored={review} close={() => setReview(null)} />}
    </div>
  );
}

function DraftReview({ s, stored, close }: { s: S; stored: StoredDraft; close: () => void }) {
  const c = s.working!;
  const d = stored.draft;
  const current = d.replaces ? c.restrictions.find((r) => r.id === d.replaces!.id) : undefined;
  const [span, setSpan] = useState(d.span);
  const impact = useMemo(() => {
    if (!d.restriction || !span) return null;
    try {
      const next = applyDraft(c, d, 'preview', { span });
      const before = analyzeCampaign(c), after = analyzeCampaign(next);
      return after.deliveries
        .map((x) => ({ x, was: before.deliveries.find((y) => y.delivery.id === x.delivery.id) }))
        .filter(({ x, was }) => !was || was.status !== x.status || JSON.stringify(was.affectedSpans) !== JSON.stringify(x.affectedSpans))
        .map(({ x, was }) => `${x.delivery.label}: ${was?.label ?? 'new'} → ${x.label}${x.affectedSpans.length ? ` at output ${x.affectedSpans.map(inclusiveLabel).join(', ')}` : ''}`);
    } catch (e) {
      return [(e as Error).message];
    }
  }, [c, d, span]);
  const fmt = (iso?: string) => (iso ? `${when(iso, c.zone).date} ${when(iso, c.zone).local}` : '—');
  const row = (label: string, was: string, now: string) => (
    <tr className={was !== now ? 'changed' : ''}><th>{label}</th><td>{was}</td><td>{now}</td></tr>
  );
  const confirm = () => {
    if (!d.restriction || !span) return;
    const ok = s.apply((x) => applyDraft(x, d, `Producer via CutRecall (${stored.via === 'rovo' ? 'Rovo draft' : 'workbench draft'})`, { span }), `Confirm embargo draft: ${d.asset?.id} ${inclusiveLabel(span)}`);
    if (ok) {
      try { sessionStorage.setItem(PENDING_KEY + c.id, d.id); } catch { /* optional */ }
      close();
    }
  };
  return (
    <div className="card draft" data-testid="draft-review">
      <div className="row"><strong className="grow">Review the drafted restriction</strong><button className="btn subtle" onClick={close}>Close</button></div>
      <p className="small muted">Read from {d.source.issueKey ? `${d.source.issueKey}${d.source.commentId ? ' · comment ' + d.source.commentId : ''}${d.source.author ? `, comment by ${d.source.author}` : ''}` : 'pasted text'}: “{d.source.text}”</p>
      <table className="diff small">
        <thead><tr><th /><th>Current</th><th>Proposed</th></tr></thead>
        <tbody>
          {row('Source', current ? `${current.asset.id}@${current.asset.revision}` : '—', d.asset ? `${d.asset.id}@${d.asset.revision}` : '?')}
          {row('Frames', current ? inclusiveLabel(current.span) : '—', span ? inclusiveLabel(span) : '?')}
          {row('Restricted before', fmt(current?.before), fmt(d.restriction?.before ?? d.before))}
          {row('Restricted from', fmt(current?.notBefore), fmt(d.restriction?.notBefore ?? d.notBefore))}
          {row('Revision', current ? `r${current.revision}` : '—', d.restriction ? `r${d.restriction.revision}` : '—')}
        </tbody>
      </table>
      {span && d.restriction && (
        <div className="row small" style={{ marginTop: 6 }}>
          <span>Adjust frames</span>
          <input type="number" aria-label="Draft first frame" value={span.start} onChange={(e) => setSpan({ start: Number(e.target.value), end: Math.max(Number(e.target.value) + 1, span.end) })} />
          <span>to</span>
          <input type="number" aria-label="Draft last frame (inclusive)" value={span.end - 1} onChange={(e) => setSpan({ start: span.start, end: Number(e.target.value) + 1 })} />
        </div>
      )}
      {d.assumptions.length > 0 && <><strong className="small">Assumptions</strong><ul className="small">{d.assumptions.map((x, i) => <li key={i}>{x}</li>)}</ul></>}
      {d.questions.length > 0 && <div className="banner warn small" data-testid="draft-questions"><div><strong>Answer before confirming</strong><ul>{d.questions.map((x, i) => <li key={i}>{x}</li>)}</ul></div></div>}
      {impact && <><strong className="small">What changes</strong><ul className="small" data-testid="draft-impact">{impact.length ? impact.map((x, i) => <li key={i}>{x}</li>) : <li>No delivery changes status.</li>}</ul></>}
      <div className="row end">
        <button className="btn primary" disabled={!d.restriction || !span} onClick={confirm} data-testid="draft-confirm">Confirm as a simulation</button>
        <span className="small muted">Then Save changes to make it the campaign's rule.</span>
      </div>
    </div>
  );
}

export type { Campaign };
