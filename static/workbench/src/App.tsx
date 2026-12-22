import { useEffect, useMemo, useRef, useState } from 'react';
import { analyzeCampaign, describeInstant, editKey, inclusiveLabel, parseInstant, planRepairs, setAsOf, setRestrictionSpan, type Campaign, type PlanOptions, type StatusCode } from '@cutrecall/engine';
import { backend, download, type Integration } from './backend.ts';
import { ArrowRight, Camera, CalendarClock, Check, ChevronRight, FileCheck2, FileText, FlaskConical, GitFork, ListVideo, Network, RefreshCcw, Save, Scissors, Undo2 } from 'lucide-react';
import { Brand, Library, Modal, Utilities } from './Library.tsx';
import { SAMPLES, failureMessage, useSession, type SessionApi } from './state.ts';
import { ErrorBoundary } from './ErrorBoundary.tsx';
import { AsOfControl, MarginLine, ReleasePanel, StillRecall } from './features.tsx';
import { DecisionBoard, Inspector, Timeline, tone } from './views.tsx';
import { AtlassianPanel, ChallengePanel, EvidencePanel, LineagePanel, RepairPanel, VerifyPanel } from './panels.tsx';

type Tab = 'timeline' | 'release' | 'repair' | 'verify' | 'challenge' | 'atlassian' | 'lineage' | 'evidence';
const icons = { release: FileCheck2, timeline: ListVideo, repair: Scissors, verify: FileCheck2, challenge: FlaskConical, atlassian: Network, lineage: GitFork, evidence: FileText };
const TABS: { id: Tab; label: string }[] = [
  { id: 'timeline', label: 'Timeline' },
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
  if (a.asOf !== b.asOf) out.push(`Release clock: ${a.asOf ?? 'Planning'} → ${b.asOf ?? 'Planning'}`);
  for (const r of b.restrictions) {
    const o = a.restrictions.find((x) => x.id === r.id);
    if (!o) out.push(`new restriction ${r.label} · ${r.asset.id} frames ${inclusiveLabel(r.span)}`);
    else if (o.span.start !== r.span.start || o.span.end !== r.span.end || o.before !== r.before || o.notBefore !== r.notBefore) out.push(`${r.label}: ${inclusiveLabel(o.span)} → ${inclusiveLabel(r.span)}${o.before !== r.before ? `, lift ${o.before ?? 'none'} → ${r.before ?? 'none'}` : ''}${o.notBefore !== r.notBefore ? `, start ${o.notBefore ?? 'none'} → ${r.notBefore ?? 'none'}` : ''}`);
  }
  for (const r of a.restrictions) if (!b.restrictions.some(x => x.id === r.id)) out.push(`removed restriction ${r.label}`);
  for (const d of b.deliveries) {
    const o = a.deliveries.find((x) => x.id === d.id);
    if (!o) {
      out.push(`new delivery ${d.label}${d.jira ? ' · ' + d.jira.key : ''}`);
      continue;
    }
    if (o.publishAt !== d.publishAt) out.push(`${d.label}: publish ${o.publishAt} → ${d.publishAt}`);
    if (editKey(o.edit) !== editKey(d.edit)) out.push(`${d.label}: timeline ${editKey(o.edit)} → ${editKey(d.edit)}`);
    if (o.render?.artifactSha256 !== d.render?.artifactSha256) out.push(`${d.label}: render ${o.render?.fileName ?? 'none'} → ${d.render?.fileName ?? 'none'}`);
    if (o.jira?.key !== d.jira?.key || o.jira?.removed !== d.jira?.removed) out.push(`${d.label}: Jira link ${o.jira?.key ?? 'none'} → ${d.jira?.key ?? 'none'}${d.jira?.removed ? ' (no longer visible)' : ''}`);
    if (o.region !== d.region || o.outlet !== d.outlet) out.push(`${d.label}: ${o.region}/${o.outlet} → ${d.region}/${d.outlet}`);
  }
  for (const d of a.deliveries) if (!b.deliveries.some((x) => x.id === d.id)) out.push(`removed delivery ${d.label}`);
  if (b.approvals.length !== a.approvals.length) out.push(`Approvals: ${a.approvals.length} → ${b.approvals.length}`);
  if (b.edits.length !== a.edits.length) out.push(`Timeline revisions: ${a.edits.length} → ${b.edits.length}`);
  if (!out.length) out.push('Only revision metadata changed.');
  return out;
}

export function App() {
  const [ctx, setCtx] = useState<{ moduleKey?: string; issueKey?: string; siteUrl?: string } | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    backend.context().then(setCtx, () => setFailed(true));
  }, []);
  if (failed) return <div className="banner warn" role="alert">Could not load the Jira context.<button className="btn" onClick={() => location.reload()}>Retry</button></div>;
  if (!ctx) return <div className="app muted" role="status">Loading…</div>;
  if (ctx.moduleKey === 'cutrecall-issue-panel' && ctx.issueKey) return <IssuePanelHost issueKey={ctx.issueKey} />;
  return <Workbench siteUrl={ctx.siteUrl} />;
}

function Workbench({ siteUrl }: { siteUrl?: string }) {
  const s = useSession();
  const [library, setLibrary] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pending, setPending] = useState<{ file: string; importFile: boolean; reset: boolean } | null>(null);
  const [generation, setGeneration] = useState(0);
  const open = async (file: string, importFile = false, reset = false, discard = false) => {
    // A saved project that cannot be analysed is never "resumed": opening it again loads a fresh copy that can be saved over it.
    const same = SAMPLES.find(x => x.file === file)?.id === s.working?.id && !!s.analysis;
    if ((!same || reset) && s.dirty && !discard) {
      setPending({ file, importFile, reset });
      return;
    }
    setPending(null);
    if ((same && !reset) || await s.loadSampleFile(file)) {
      setImporting(importFile);
      setLibrary(false);
      setGeneration(n => n + 1);
      window.scrollTo(0, 0);
    }
  };
  if (s.loading) return <div className="loading" role="status"><img src="./icon.svg" alt="" width="36" />Opening workbench…</div>;
  return <>
    {library || !s.working || !s.analysis ? <Library s={s} open={open} /> :
      <Studio key={generation} siteUrl={siteUrl} s={s} importing={importing} open={open} home={() => { setLibrary(true); window.scrollTo(0, 0); }} />}
    {pending && <Modal title="Discard unsaved changes?" close={() => setPending(null)}>
      <p>Your saved revision will stay available. The current simulation will be lost.</p>
      <div className="row end"><button className="btn" onClick={() => setPending(null)}>Cancel</button>
      <button className="btn danger" onClick={() => open(pending.file, pending.importFile, pending.reset, true)}>Discard changes</button></div>
    </Modal>}
  </>;
}

function Studio({ s, siteUrl, home, open, importing }: { s: SessionApi; siteUrl?: string; home: () => void; open: (file: string, importFile?: boolean, reset?: boolean) => void; importing: boolean }) {
  const c = s.working!;
  const a = s.analysis!;
  const selectionKey = 'cutrecall.selection.' + c.id;
  const [sel, setSel] = useState(() => {
    let id: string | null = null;
    try { id = sessionStorage.getItem(selectionKey); } catch { /* optional */ }
    return (a.deliveries.find(d => d.delivery.id === id) ?? a.deliveries.find(d => d.status === 'takedown-required') ?? a.deliveries.find(d => d.status === 'hold') ?? a.deliveries[0])?.delivery.id;
  });
  const [frame, setFrame] = useState<number | null>(null);
  const [tab, setTab] = useState<Tab>(importing ? 'challenge' : 'timeline');
  const [zoom, setZoom] = useState<'restriction' | 'full'>('restriction');
  const [previewOn, setPreviewOn] = useState(false);
  const [opts, setOpts] = useState<PlanOptions>({ mode: 'preserve-launch' });
  const [stillOpen, setStillOpen] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [integrations, setIntegrations] = useState<Record<string, Integration>>(
    backend.kind === 'local' ? { jira: 'disconnected', teamworkGraph: 'disconnected', rovo: 'disconnected', storage: 'disconnected' } : { jira: 'unverified', teamworkGraph: 'unverified', rovo: 'unverified', storage: 'unverified' },
  );
  useEffect(() => {
    // A result for an earlier saved cut cannot certify the next revision.
    if (backend.kind !== 'local') setIntegrations(prev => ({ ...prev, teamworkGraph: 'unverified' }));
  }, [c.id, s.saved?.revision, s.saved?.digest]);
  const plan = useMemo(() => planRepairs(c, opts, a), [c, a, opts]);
  const preview = previewOn && !!plan.after;
  const shown = preview ? plan.after!.analysis : a;
  const previous = useRef(a);
  const r = c.restrictions[0];
  const sample = SAMPLES.find(x => x.id === c.id);
  const asset = c.assets.find(x => x.id === r?.asset.id && x.revision === r.asset.revision);
  const lift = r?.before ? describeInstant(parseInstant(r.before), c.zone) : null;
  const submitted = s.pendingGraph?.campaign ?? c;
  const changes = s.saved ? diff(s.saved.campaign, submitted) : [];
  const baseline = useMemo(() => {
    if (!s.saved || !s.dirty) return null;
    try { return analyzeCampaign(s.saved.campaign); } catch { return null; } // a saved revision that cannot be analysed has no baseline to compare with
  }, [s.saved, s.dirty]);
  const changesToHolds = baseline && !preview ? a.deliveries.filter(d => d.status === 'hold' &&
    baseline.deliveries.find(x => x.delivery.id === d.delivery.id)?.status !== 'hold') : [];
  const select = (id: string, f: number | null = null) => { setSel(id); setFrame(f); };
  const go = (next: Tab) => {
    if (next !== 'timeline' && next !== 'repair') setPreviewOn(false);
    setTab(next);
  };
  useEffect(() => {
    if (importing) document.querySelector<HTMLInputElement>('[data-testid="otio-file"]')?.focus();
  }, [importing]);
  useEffect(() => {
    if (sel) try { sessionStorage.setItem(selectionKey, sel); } catch { /* optional */ }
  }, [sel, selectionKey]);
  useEffect(() => {
    if (previous.current === a) return;
    const prior = previous.current;
    previous.current = a;
    setPreviewOn(false);
    setFrame(null);
    const newlyHeld = a.deliveries.find(d => d.status === 'hold' && prior.deliveries.find(x => x.delivery.id === d.delivery.id)?.status !== 'hold');
    if (newlyHeld) setSel(newlyHeld.delivery.id);
    else if (!a.deliveries.some(d => d.delivery.id === sel)) setSel(a.deliveries[0]?.delivery.id);
  }, [a, sel]);
  const updateRange = (start: number, end: number) => {
    if (!r || (r.span.start === start && r.span.end === end)) return;
    s.apply(x => {
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || (asset && (start < asset.available.start || end > asset.available.end))) {
        throw new Error('Enter a valid inclusive range' + (asset ? ' within source frames ' + inclusiveLabel(asset.available) : '') + '.');
      }
      return setRestrictionSpan(x, r.id, start, end);
    }, `Restriction ${start}–${end - 1}`);
  };
  const selectPreview = (on: boolean) => {
    setPreviewOn(on);
    setFrame(null);
    if (on) {
      setTab('timeline');
      requestAnimationFrame(() => document.getElementById('board-h')?.scrollIntoView({ block: 'start' }));
    }
  };
  const current = shown.deliveries.find(d => d.delivery.id === sel);
  return <div className="app">
    <header className="topbar">
      <Brand home={home} /><ChevronRight className="divider" />
      <select aria-label="Switch sample" value={sample?.file ?? ''} onChange={e => open(e.target.value)} disabled={s.saving}>
        {SAMPLES.map(x => <option key={x.file} value={x.file}>{x.title}</option>)}
      </select>
      {c.synthetic && <span className="badge sample">Sample data</span>}
      <span className="grow" /><Utilities />
    </header>
    <div className="workspace-head row">
      <h1>Release overview</h1>
      <span className="muted small">Rev {s.saved?.revision}</span>
      {s.dirty ? <span className="badge preview">Unsaved simulation</span> : <span className="saved"><Check />Saved</span>}
      <span className="grow" />
      <div className="actions row">
        <button className="btn subtle" onClick={() => setStillOpen(true)} data-testid="still-open"><Camera />Recall from a still</button>
        {sample && <button className="btn quiet" onClick={() => open(sample.file, false, true)} disabled={s.saving} data-testid="reload-sample"><RefreshCcw />Reload sample</button>}
        <button className="btn subtle" disabled={!s.canUndo} onClick={s.undoLast} title={s.undoLabel ? 'Undo ' + s.undoLabel : undefined}><Undo2 />Undo</button>
        {s.dirty && <button className="btn subtle" disabled={s.saving} onClick={s.resetToSaved} data-testid="reset-saved">Return to saved</button>}
        <button className="btn" disabled={!s.dirty || s.saving} onClick={() => setReviewing(true)} data-testid="save"><Save />Save changes…</button>
      </div>
    </div>
    {r && <section className="rule card" aria-label="Restriction">
      <div className="rule-name"><span className="tile"><Camera /></span><div><strong>{r.label}</strong><div className="muted small">{asset?.label.split(' · ')[0] ?? r.asset.id} · v{r.asset.revision}</div></div></div>
      <div className="range-controls">
        <div className="range-inputs">
          <span className="small muted">Frames</span>
          <FrameInput label="First restricted frame" value={r.span.start} min={asset?.available.start ?? 0} max={r.span.end - 1} commit={v => updateRange(v, r.span.end)} />
          <ArrowRight />
          <FrameInput label="Last restricted frame (inclusive)" testId="end-inclusive" value={r.span.end - 1} min={r.span.start} max={asset ? asset.available.end - 1 : undefined} commit={v => updateRange(r.span.start, v + 1)} />
        </div>
        <div className="row">
          <button className="btn subtle" disabled={r.span.end <= r.span.start + 1} onClick={() => updateRange(r.span.start, r.span.end - 1)} aria-label="Shrink restriction by one frame">−1 frame</button>
          <button className="btn primary" disabled={!!asset && r.span.end >= asset.available.end} onClick={() => updateRange(r.span.start, r.span.end + 1)} data-testid="plus-one">+1 frame</button>
        </div>
      </div>
      <div className="rule-clock"><CalendarClock /><div><strong>{lift ? 'Lifts ' + lift.local.slice(11) : 'No scheduled lift'}</strong><div className="small muted">{lift ? lift.utc.slice(0, 10) + ' · ' + lift.utc.slice(11, 16) + ' UTC' : 'All publication times'}</div></div></div>
    </section>}
    {stillOpen && <StillRecall s={s} close={() => setStillOpen(false)} />}
    {reviewing && <Modal title="Review changes before saving" close={() => !s.saving && setReviewing(false)}>
      {submitted.asOf && <div className="banner warn small" data-testid="asof-warning"><div>
        <strong>This revision carries a simulated publication clock</strong> · {describeInstant(parseInstant(submitted.asOf), submitted.zone).local}.
        <div>This is a simulation and not a real publication: nothing is published or taken down. Jira release checks decide at the real time of the transition, not by this clock.</div>
      </div></div>}
      {s.pendingGraph && <p>Graph check {s.pendingGraph.reference} · {s.pendingGraph.at}. Jira will be checked again before saving.</p>}
      <ul>{changes.map((x, i) => <li key={i}>{x}</li>)}</ul>
      {submitted !== c && <div className="banner warn"><div><strong>These later edits will stay unsaved</strong>
        <ul>{diff(submitted, c).map((x, i) => <li key={i}>{x}</li>)}</ul></div></div>}
      <p className="muted">{backend.kind === 'local' ? 'This saves the project in this browser.' : 'This saves the shared project in Forge and attempts to sync Release clearance on linked Jira items.'} No workflow transition or publication is performed.</p>
      <div className="row end"><button className="btn" disabled={s.saving} onClick={() => setReviewing(false)}>Cancel</button>
      <button className="btn primary" disabled={s.saving} onClick={async () => { await s.save(); setReviewing(false); }}>{s.saving ? 'Saving…' : 'Confirm save'}</button></div>
    </Modal>}
    {s.saveNotice && <div className="banner info" role="status">{s.saveNotice}</div>}
    {s.error && <div className="banner hold" role="alert"><span className="grow">{s.error}</span>
      {(s.pendingGraph || s.conflict) && s.dirty && <><span>Keep a copy of your edits before {s.conflict ? 'reloading' : 'returning to saved'}.</span>
        <button className="btn" onClick={() => download(`cutrecall-${c.id}-unsaved.json`, JSON.stringify(c))}>Download unsaved copy</button></>}
      {s.conflict && !s.pendingGraph && <button className="btn" onClick={() => location.reload()}>Reload latest revision</button>}<button className="btn subtle" onClick={() => s.setError('')}>Dismiss</button></div>}
    <div className="sr-only" aria-live="polite">{s.lastAction}</div>
    {c.asOf && <div className="banner warn small">
      <span className="grow"><b>Simulated publication clock</b> · {describeInstant(parseInstant(c.asOf), c.zone).local}. Earlier releases are treated as public. No publication or removal has been performed.</span>
      <button className="btn" onClick={() => s.apply(x => setAsOf(x, null), 'Return to planning')}>Return to planning</button>
    </div>}
    <div className="row handoff-clock"><AsOfControl s={s} /></div>
    <DecisionBoard extra={d => <MarginLine a={shown} d={d} />} a={shown} selected={sel} onSelect={id => { select(id); if (tab !== 'verify') go('timeline'); }} preview={preview} />
    {changesToHolds.length > 0 && <div className="delta small" role="status">
      <strong>New hold since rev {s.saved?.revision}</strong>
      {changesToHolds.map(d => <button key={d.delivery.id} onClick={() => { select(d.delivery.id); go('timeline'); }}>
        {d.delivery.label} · {d.headline} <ArrowRight />
      </button>)}
    </div>}
    {preview && <div className="banner info"><span className="grow">{a.counts.hold} holds → {shown.counts.hold} holds · {plan.reExports.length} fresh exports · {plan.reviews.length} approvals needed</span><button className="btn" onClick={() => selectPreview(false)}>Exit preview</button></div>}
    <nav className="tabs" role="tablist" aria-label="Workbench sections">
      {TABS.map((t,i) => {
        const Icon = icons[t.id];
        return <button key={t.id} id={'tab-' + t.id} role="tab" className="tab" aria-selected={tab === t.id} aria-controls="tools" tabIndex={tab === t.id ? 0 : -1} onClick={() => go(t.id)} data-testid={'tab-' + t.id}
          onKeyDown={e => {
            const index = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
            if (index === null) return;
            e.preventDefault();
            const id = TABS[(index + TABS.length) % TABS.length]!.id;
            go(id);
            document.getElementById('tab-' + id)?.focus();
          }}><Icon />{t.label}</button>;
      })}
    </nav>
    <div role="tabpanel" id="tools" aria-labelledby={'tab-' + tab}>
      <ErrorBoundary label={TABS.find(t => t.id === tab)?.label} resetKeys={[tab, c]}>
      {tab === 'timeline' && <div className="layout">
        <main>
          <div className="card timeline-shell">
            <div className="row"><h2 className="grow">Frame timeline</h2>
              <div className="segmented">
                <button aria-pressed={zoom === 'restriction'} onClick={() => setZoom('restriction')}>Around restriction</button>
                <button aria-pressed={zoom === 'full'} onClick={() => setZoom('full')}>Whole clip</button>
              </div>
            </div>
            {r && <Timeline a={shown} restrictionId={r.id} selected={sel} onSelect={select} onFrame={select} zoom={zoom} frame={frame} />}
            <details className="findings"><summary>Findings ({shown.deliveries.reduce((n,d) => n + d.violations.length, 0)})</summary>
              <ul className="plain small" data-testid="findings">
                {shown.deliveries.flatMap(d => d.violations.map(f => <li key={f.id}>
                  <button className="btn subtle" onClick={() => select(d.delivery.id, f.outputSpans[0]!.start)}>Inspect</button>{' '}
                  <strong>{d.delivery.label}</strong> output {f.outputSpans.map(inclusiveLabel).join(', ')} shows {c.restrictions.find(x => x.id === f.restrictionId)?.asset.id} {f.sourceFrames.map(inclusiveLabel).join(', ')} ({f.certainty}) · {f.policy.reasons.join('; ')}
                </li>))}
                {shown.deliveries.every(d => !d.violations.length) && <li>No prohibited matches found. Check any unresolved deliveries before release.</li>}
              </ul>
            </details>
          </div>
          <button className="plan-link" onClick={() => go('repair')}><Scissors /><span><b>Repair plan</b><small>{plan.after ? `${plan.chosen.length} proposed action${plan.chosen.length === 1 ? '' : 's'} · ${plan.reExports.length} fresh exports · ${plan.after.holds.length} remaining holds` : plan.requirements.length ? 'Review constraints and available alternatives' : 'No prohibited occurrences'}</small></span><ArrowRight /></button>
        </main>
        <Inspector a={shown} bundle={s.bundle} deliveryId={sel} frame={frame} setFrame={setFrame} siteUrl={siteUrl} />
      </div>}
      {(tab === 'repair' || tab === 'timeline') && <div className={tab === 'timeline' ? 'inline-plan' : ''}>
        {tab === 'timeline' && <h2>Repair plan</h2>}
        <RepairPanel s={s} a={a} plan={plan} opts={opts} setOpts={o => { setOpts(o); setPreviewOn(false); }} previewOn={preview} onPreview={selectPreview} />
      </div>}
      {tab === 'release' && <ReleasePanel s={s} a={a} />}
      {tab === 'verify' && current && <VerifyPanel key={current.delivery.id} s={s} a={a} deliveryId={current.delivery.id} />}
      {tab === 'challenge' && <>
        <div className="card row">
          <div className="grow"><h2>Publication clock</h2><small>Check what would already be public at a release or embargo boundary.</small></div>
          <select aria-label="Simulate as of" value={c.asOf ?? ''} onChange={event => {
            const next = event.target.value;
            s.apply(x => setAsOf(x, next || null), next ? 'Simulate as of ' + next : 'Return to planning');
          }}>
            <option value="">Planning · before publication</option>
            {[...new Set([...c.deliveries.map(d => d.publishAt), ...c.restrictions.flatMap(rule => rule.before ? [rule.before] : []), ...(c.asOf ? [c.asOf] : [])])]
              .sort((x, y) => parseInstant(x) - parseInstant(y)).map(time =>
                <option key={time} value={time}>{describeInstant(parseInstant(time), c.zone).local} · {c.deliveries.find(d => d.publishAt === time)?.label ?? (c.restrictions.some(rule => rule.before === time) ? 'Embargo lift' : 'Simulation')}</option>)}
          </select>
        </div>
        <ChallengePanel s={s} a={a} />
      </>}
      {tab === 'atlassian' && <AtlassianPanel s={s} a={a} plan={plan} opts={opts} siteUrl={siteUrl} integrations={integrations} setIntegrations={setIntegrations} inspect={id => { select(id); go('timeline'); }} />}
      {tab === 'lineage' && <LineagePanel a={a} inspect={(id, f) => { select(id, f); go('timeline'); }} />}
      {tab === 'evidence' && <EvidencePanel opts={opts} s={s} a={a} plan={plan} integrations={integrations} />}
      </ErrorBoundary>
    </div>
  </div>;
}

function FrameInput({ value, min, max, commit, label, testId }: { value: number; min: number; max?: number; commit: (v: number) => void; label: string; testId?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input type="number" min={min} max={max} value={draft ?? value} aria-label={label} data-testid={testId}
    onChange={e => setDraft(e.target.value)}
    onBlur={() => { if (draft !== null && draft !== '') commit(Number(draft)); setDraft(null); }}
    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') setDraft(null); }} />;
}

function IssuePanelHost({ issueKey }: { issueKey: string }) {
  const [attempt, setAttempt] = useState(0);
  return <ErrorBoundary label="the issue panel" onReset={() => setAttempt(n => n + 1)}>
    <IssuePanel key={attempt} issueKey={issueKey} />
  </ErrorBoundary>;
}

function IssuePanel({ issueKey }: { issueKey: string }) {
  const [data, setData] = useState<{ campaign: { label: string; revision: number; synthetic: boolean } | null; generated?: { role: string; summary: string }; deliveries?: { id: string; label: string; statusLabel: string; status: StatusCode; clearance?: string; policyReview?: string | null; simulatedClock?: string | null; headline: string; output: string[]; nextAction: string; owner: string | null; path: string | null }[] } | null>(null);
  const [err, setErr] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setErr('');
    setData(null);
    backend.call<NonNullable<typeof data>>('issueContext').then(
      (r) => { if (current) { if (r.ok) setData(r.data); else setErr(failureMessage(r)); } },
      (e: unknown) => { if (current) setErr((e as Error)?.message || 'Could not load this work item.'); },
    );
    return () => { current = false; };
  }, [issueKey, attempt]);
  if (err) return <div className="issuepanel banner warn small" role="alert"><span className="grow">{err}</span><button className="btn" onClick={() => setAttempt(n => n + 1)}>Retry</button></div>;
  if (!data) return <div className="issuepanel muted small">Loading CutRecall…</div>;
  if (!data.campaign) return <div className="issuepanel small">No delivery is mapped to {issueKey}. Open Apps → CutRecall to review mappings.</div>;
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
          <div className="row" style={{ justifyContent: 'space-between' }}><strong>{d.label}</strong><span className={'status ' + tone(d.status)}>{d.statusLabel}</span></div>
          {d.clearance && <div className="small">Release clearance · <strong data-testid={`clearance-${d.id}`}>{d.clearance}</strong></div>}
          <div className="small">{d.headline}</div>
          {d.policyReview && <div className="banner warn small" data-testid={`policy-review-${d.id}`}><span><strong>Policy source needs review</strong> · {d.policyReview}</span></div>}
          {d.simulatedClock && <div className="small muted">The saved project carries a simulated clock. This panel, the release gate and Release clearance use real time.</div>}
          {d.output.length > 0 && <div className="small">Output frames <span className="tc">{d.output.join(', ')}</span></div>}
          {d.path && <div className="small muted">{d.path}</div>}
          <div className="small">Next: {d.nextAction}{d.owner ? ` · ${d.owner}` : ''}</div>
        </div>
      ))}
      <p className="small muted">Open Apps → CutRecall for the full workbench.</p>
    </div>
  );
}
