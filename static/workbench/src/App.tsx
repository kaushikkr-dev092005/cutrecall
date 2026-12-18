import { useEffect, useMemo, useState } from 'react';
import { analyzeCampaign, describeInstant, editKey, inclusiveLabel, parseInstant, planRepairs, setRestrictionSpan, type Campaign, type PlanOptions } from '@cutrecall/engine';
import { backend, type Integration } from './backend.ts';
import { SAMPLES, useSession } from './state.ts';
import { DecisionBoard, Inspector, StatusLabel, Timeline } from './views.tsx';
import { AtlassianPanel, ChallengePanel, EvidencePanel, LineagePanel, RepairPanel, VerifyPanel } from './panels.tsx';
import { AsOfControl, MarginLine, ReleasePanel, StillRecall } from './features.tsx';

type Tab = 'repair' | 'verify' | 'release' | 'challenge' | 'atlassian' | 'lineage' | 'evidence';
const TABS: { id: Tab; label: string }[] = [
  { id: 'repair', label: 'Repair plan' },
  { id: 'verify', label: 'Verify & approve' },
  { id: 'release', label: 'Release gate & intake' },
  { id: 'challenge', label: 'Judge challenge' },
  { id: 'atlassian', label: 'Jira & Teamwork Graph' },
  { id: 'lineage', label: 'Generational Recall' },
  { id: 'evidence', label: 'Evidence' },
];

function diff(a: Campaign, b: Campaign): string[] {
  const out: string[] = [];
  for (const r of b.restrictions) {
    const o = a.restrictions.find((x) => x.id === r.id);
    if (!o) out.push(`new restriction ${r.label}: ${r.asset.id} frames ${inclusiveLabel(r.span)}${r.before ? `, before ${r.before}` : ''}${r.notBefore ? `, from ${r.notBefore}` : ''}`);
    else if (o.span.start !== r.span.start || o.span.end !== r.span.end || o.before !== r.before || o.notBefore !== r.notBefore)
      out.push(`${r.label}: ${inclusiveLabel(o.span)} → ${inclusiveLabel(r.span)}${o.before !== r.before ? `, lift ${o.before ?? 'none'} → ${r.before ?? 'none'}` : ''}${o.notBefore !== r.notBefore ? `, start ${o.notBefore ?? 'none'} → ${r.notBefore ?? 'none'}` : ''}`);
  }
  for (const r of a.restrictions) if (!b.restrictions.some((x) => x.id === r.id)) out.push(`removed restriction ${r.label}`);
  if (a.asOf !== b.asOf) out.push(`As-of clock: ${a.asOf ?? 'planning mode'} → ${b.asOf ?? 'planning mode'}`);
  for (const d of b.deliveries) {
    const o = a.deliveries.find((x) => x.id === d.id);
    if (!o) {
      out.push(`new delivery ${d.label}`);
      continue;
    }
    if (o.publishAt !== d.publishAt) out.push(`${d.label}: publish ${o.publishAt} → ${d.publishAt}`);
    if (editKey(o.edit) !== editKey(d.edit)) out.push(`${d.label}: timeline ${editKey(o.edit)} → ${editKey(d.edit)}`);
    if (o.render?.artifactSha256 !== d.render?.artifactSha256) out.push(`${d.label}: render ${o.render?.fileName ?? 'none'} → ${d.render?.fileName ?? 'none'}`);
    if (o.jira?.key !== d.jira?.key || o.jira?.removed !== d.jira?.removed) out.push(`${d.label}: Jira link ${o.jira?.key ?? 'none'} → ${d.jira?.key ?? 'none'}${d.jira?.removed ? ' (removed)' : ''}`);
    if (o.region !== d.region || o.outlet !== d.outlet) out.push(`${d.label}: ${o.region}/${o.outlet} → ${d.region}/${d.outlet}`);
  }
  for (const d of a.deliveries) if (!b.deliveries.some((x) => x.id === d.id)) out.push(`removed delivery ${d.label}`);
  if (b.approvals.length !== a.approvals.length) out.push(`${b.approvals.length - a.approvals.length} new approval(s)`);
  if (b.edits.length !== a.edits.length) out.push(`${b.edits.length - a.edits.length} new timeline revision(s)`);
  return out;
}

export function App() {
  const [ctx, setCtx] = useState<{ moduleKey?: string; issueKey?: string; siteUrl?: string } | null>(null);
  useEffect(() => {
    backend.context().then(setCtx, () => setCtx({}));
  }, []);
  if (!ctx) return <div className="app muted">Loading…</div>;
  if (ctx.moduleKey === 'cutrecall-issue-panel' && ctx.issueKey) return <IssuePanel issueKey={ctx.issueKey} />;
  return <Workbench siteUrl={ctx.siteUrl} />;
}

function Workbench({ siteUrl }: { siteUrl?: string }) {
  const s = useSession();
  const [sel, setSel] = useState<string | undefined>();
  const [frame, setFrame] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>('repair');
  const [zoom, setZoom] = useState<'restriction' | 'full'>('restriction');
  const [previewOn, setPreviewOn] = useState(false);
  const [opts, setOpts] = useState<PlanOptions>({ mode: 'preserve-launch' });
  const [reviewing, setReviewing] = useState(false);
  const [stillOpen, setStillOpen] = useState(false);
  const [integrations, setIntegrations] = useState<Record<string, Integration>>(
    backend.kind === 'local' ? { jira: 'disconnected', teamworkGraph: 'disconnected', rovo: 'disconnected', storage: 'disconnected' } : { jira: 'unverified', teamworkGraph: 'unverified', rovo: 'unverified', storage: 'unverified' },
  );
  const [timing, setTiming] = useState<number | null>(null);
  const a = s.analysis;
  const plan = useMemo(() => (s.working && a ? planRepairs(s.working, opts, a) : null), [s.working, a, opts]);
  const shown = previewOn && plan?.after ? plan.after.analysis : a;

  useEffect(() => {
    if (!s.working) return;
    const t0 = performance.now();
    analyzeCampaign(s.working);
    setTiming(Math.round((performance.now() - t0) * 10) / 10);
  }, [s.working]);
  useEffect(() => {
    if (a && (!sel || !a.deliveries.some((d) => d.delivery.id === sel))) {
      const first = a.deliveries.find((d) => d.status === 'hold') ?? a.deliveries[0];
      setSel(first?.delivery.id);
      setFrame(null);
    }
  }, [a, sel]);

  if (!s.working || !a || !plan || !shown) {
    return (
      <div className="app">
        <div className="topbar"><h1>CutRecall</h1><span className="muted">Frame-exact footage recall for releases in Jira</span></div>
        {s.error && <div className="banner hold" role="alert">{s.error}</div>}
        <div className="grid2" style={{ marginTop: 16 }}>
          {SAMPLES.map((x, i) => (
            <div key={x.file} className="card">
              <span className="badge sample">Sample data</span>
              <h2 style={{ marginTop: 8 }}>{x.title}</h2>
              <p className="muted">{x.blurb}</p>
              <button className={`btn big ${i === 0 ? 'primary' : ''}`} disabled={s.loading} onClick={() => s.loadSampleFile(x.file)} data-testid={`load-${x.file}`}>
                {i === 0 ? 'Load sample launch' : 'Load independent project'}
              </button>
            </div>
          ))}
        </div>
        <p className="small muted" style={{ marginTop: 12 }}>Loading a sample writes nothing to Jira. Samples are synthetic calibration media with fictional people and policies. You can import your own OpenTimelineIO files from the Judge challenge tab after loading.</p>
      </div>
    );
  }
  const c = s.working;
  const r = c.restrictions[0];
  const sample = SAMPLES.find((x) => x.id === c.id);
  const lift = r?.before ? describeInstant(parseInstant(r.before), c.zone) : null;
  const changes = s.saved ? diff(s.saved.campaign, c) : [];
  const stepEnd = (by: number) => r && s.apply((x) => setRestrictionSpan(x, r.id, r.span.start, Math.max(r.span.start + 1, r.span.end + by)), `${by > 0 ? '+' : ''}${by} frame: restriction ${inclusiveLabel({ start: r.span.start, end: r.span.end + by })}`);
  const selD = shown.deliveries.find((d) => d.delivery.id === sel);
  return (
    <div className="app">
      <header className="topbar">
        <h1>CutRecall</h1>
        {c.synthetic && <span className="badge sample">Sample data</span>}
        <span><strong>{c.label.replace(/^Sample · /, '')}</strong> <span className="muted small">rev {s.saved?.revision ?? '—'}</span></span>
        {backend.kind === 'local' && <span className="badge" title="Atlassian integrations are disconnected">Local preview</span>}
        <span className="grow" />
        {sample && <button className="btn subtle" onClick={() => s.loadSampleFile(sample.file)} data-testid="reload-sample" title="Reloads the local sample. Never deletes Jira work.">Reload sample</button>}
        <select aria-label="Switch sample" value={sample?.file ?? ''} onChange={(e) => e.target.value && s.loadSampleFile(e.target.value)}>
          {SAMPLES.map((x) => <option key={x.file} value={x.file}>{x.title}</option>)}
        </select>
      </header>
      {r && (
        <div className="row" style={{ marginTop: 8 }}>
          <div className="control" aria-label="Restriction">
            <span className="small muted">{c.assets.find((x) => x.id === r.asset.id)?.label ?? r.asset.id} · {r.label}</span>
            <label className="small">frames <input type="number" aria-label="First restricted frame" value={r.span.start} min={0} onChange={(e) => s.apply((x) => setRestrictionSpan(x, r.id, Number(e.target.value), Math.max(Number(e.target.value) + 1, r.span.end)), 'Restriction start')} /></label>
            <label className="small">to <input type="number" aria-label="Last restricted frame (inclusive)" value={r.span.end - 1} min={r.span.start} onChange={(e) => s.apply((x) => setRestrictionSpan(x, r.id, r.span.start, Number(e.target.value) + 1), 'Restriction end')} data-testid="end-inclusive" /></label>
            <span className="small muted">inclusive</span>
            <button className="btn" onClick={() => stepEnd(-1)} aria-label="Shrink restriction by one frame">−1 frame</button>
            <button className="btn primary" onClick={() => stepEnd(1)} data-testid="plus-one">+1 frame</button>
            <button className="btn subtle" onClick={() => setStillOpen(true)} data-testid="still-open" title="Paste a screenshot to find the source frame it shows">Recall from a still…</button>
          </div>
          {lift && <div className="control small"><span className="muted">lifts</span> <span className="tc">{lift.local.slice(11)}</span> <span className="muted tc">({lift.utc.slice(11, 16)} UTC)</span></div>}
          <AsOfControl s={s} />
          <div className="control small">
            {s.dirty ? <span className="badge preview">Unsaved simulation</span> : <span className="muted">Saved</span>}
            <button className="btn subtle" disabled={!s.canUndo} onClick={s.undoLast} title={s.undoLabel ? `Undo ${s.undoLabel}` : undefined}>Undo</button>
            <button className="btn subtle" disabled={!s.dirty} onClick={s.resetToSaved} data-testid="reset-saved">Return to saved</button>
            <button className="btn" disabled={!s.dirty} onClick={() => setReviewing(true)} data-testid="save">Save changes…</button>
          </div>
          {timing !== null && <span className="small muted" title="Full re-analysis of every delivery in this browser">analysis {timing} ms</span>}
        </div>
      )}
      {reviewing && (
        <div className="banner info" role="dialog" aria-label="Review changes before saving">
          <div className="grow">
            <strong>Save these changes as a new revision?</strong>
            <ul className="small" style={{ margin: '4px 0' }}>{changes.map((x, i) => <li key={i}>{x}</li>)}</ul>
            <span className="small">Saving checks that nobody else saved first. It does not change Jira, publish anything or alter the real schedule.</span>
          </div>
          <button className="btn primary" onClick={async () => { await s.save(); setReviewing(false); }}>Confirm save</button>
          <button className="btn subtle" onClick={() => setReviewing(false)}>Cancel</button>
        </div>
      )}
      {s.error && <div className="banner hold" role="alert">{s.error} <button className="btn subtle" onClick={() => s.setError('')}>Dismiss</button></div>}
      {s.lastAction && <div className="sr-only" aria-live="polite">{s.lastAction}</div>}
      <div className="layout">
        <main style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 12 }}>
          <DecisionBoard a={shown} selected={sel} onSelect={(id) => { setSel(id); setFrame(null); }} preview={previewOn && !!plan.after} extra={(d) => <MarginLine a={shown} d={d} />} />
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <span className="small muted">Ruler</span>
            <button className="btn subtle" aria-pressed={zoom === 'restriction'} onClick={() => setZoom('restriction')}>Around restriction</button>
            <button className="btn subtle" aria-pressed={zoom === 'full'} onClick={() => setZoom('full')}>Whole clip</button>
          </div>
          {r && <Timeline a={shown} restrictionId={r.id} selected={sel} onSelect={(id) => { setSel(id); setFrame(null); }} onFrame={(id, f) => { setSel(id); setFrame(f); }} zoom={zoom} />}
          <section aria-label="Findings list" className="card">
            <h2>Findings</h2>
            <ul className="plain small" data-testid="findings">
              {shown.deliveries.flatMap((d) => d.violations.map((f) => (
                <li key={f.id}>
                  <button className="btn subtle" onClick={() => { setSel(d.delivery.id); setFrame(f.outputSpans[0]!.start); }}>Inspect</button>{' '}
                  <strong>{d.delivery.label}</strong> output <span className="tc">{f.outputSpans.map(inclusiveLabel).join(', ')}</span> shows {r?.asset.id} <span className="tc">{f.sourceFrames.map(inclusiveLabel).join(', ')}</span> ({f.certainty}) · {f.policy.reasons.join('; ')}
                </li>
              )))}
              {shown.deliveries.every((d) => !d.violations.length) && <li>No restricted frames reach any output under the active rules. Checked {shown.deliveries.length} deliveries.</li>}
            </ul>
          </section>
        </main>
        <Inspector a={shown} bundle={s.bundle} deliveryId={sel} frame={frame} setFrame={setFrame} siteUrl={siteUrl} />
      </div>
      <nav className="tabs" role="tablist" aria-label="Workbench sections">
        {TABS.map((t) => (
          <button key={t.id} role="tab" className="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} data-testid={`tab-${t.id}`}>{t.label}</button>
        ))}
      </nav>
      <div role="tabpanel">
        {tab === 'repair' && <RepairPanel s={s} a={a} plan={plan} opts={opts} setOpts={setOpts} previewOn={previewOn} onPreview={setPreviewOn} />}
        {tab === 'verify' && sel && <VerifyPanel s={s} a={a} deliveryId={sel} />}
        {tab === 'release' && <ReleasePanel s={s} a={a} />}
        {tab === 'challenge' && <ChallengePanel s={s} a={a} />}
        {tab === 'atlassian' && <AtlassianPanel s={s} a={a} plan={plan} opts={opts} siteUrl={siteUrl} integrations={integrations} setIntegrations={setIntegrations} />}
        {tab === 'lineage' && <LineagePanel a={a} />}
        {tab === 'evidence' && <EvidencePanel s={s} a={a} plan={plan} integrations={integrations} />}
      </div>
      {selD && <div className="sr-only">Selected {selD.delivery.label}: <StatusLabel d={selD} /></div>}
      {stillOpen && <StillRecall s={s} close={() => setStillOpen(false)} />}
    </div>
  );
}

function IssuePanel({ issueKey }: { issueKey: string }) {
  const [data, setData] = useState<{ campaign: { label: string; revision: number; synthetic: boolean } | null; generated?: { role: string; summary: string }; deliveries?: { id: string; label: string; statusLabel: string; status: string; clearance?: string; headline: string; output: string[]; nextAction: string; owner: string | null; path: string | null }[] } | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    backend.call<NonNullable<typeof data>>('issueContext').then((r) => (r.ok ? setData(r.data) : setErr(r.error)));
  }, [issueKey]);
  if (err) return <div className="issuepanel banner warn small">{err}</div>;
  if (!data) return <div className="issuepanel muted small">Loading CutRecall…</div>;
  if (!data.campaign) return <div className="issuepanel small">No CutRecall campaign is saved on this site. Open Apps → CutRecall.</div>;
  return (
    <div className="issuepanel" data-testid="issue-panel">
      <div className="row small">
        {data.campaign.synthetic && <span className="badge sample">Sample</span>}
        <strong>{data.campaign.label}</strong>
        <span className="muted">rev {data.campaign.revision}</span>
      </div>
      {data.generated && <p className="small">This work item was created by CutRecall ({data.generated.role}).</p>}
      {!data.deliveries?.length && <p className="small muted">No delivery is mapped to {issueKey}.</p>}
      {data.deliveries?.map((d) => (
        <div key={d.id} className="card" style={{ marginTop: 6 }}>
          <div className="row" style={{ justifyContent: 'space-between' }}><strong>{d.label}</strong><span className={`badge`}>{d.statusLabel}</span></div>
          <div className="small">{d.headline}</div>
          {d.clearance && <div className="small">Release clearance: <strong data-testid={`clearance-${d.id}`}>{d.clearance}</strong></div>}
          {d.output.length > 0 && <div className="small">Output frames <span className="tc">{d.output.join(', ')}</span></div>}
          {d.path && <div className="small muted">{d.path}</div>}
          <div className="small">Next: {d.nextAction}{d.owner ? ` · ${d.owner}` : ''}</div>
        </div>
      ))}
      <p className="small muted">Open Apps → CutRecall for the full workbench.</p>
    </div>
  );
}
