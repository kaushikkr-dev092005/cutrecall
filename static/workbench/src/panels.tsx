import { ArrowRight, Download, Eye, FileVideo, GitBranch } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { correctedTimelines, downloadCorrected } from './features.tsx';
import {
  addDelivery,
  alignSequences,
  addEdits,
  approve,
  attachRender,
  buildEvidence,
  describeInstant,
  editKey,
  importBundledTimeline,
  importSampleRevision,
  importOtio,
  inclusiveLabel,
  linkDelivery,
  localToInstant,
  compareHandoff,
  projectLinks,
  type Handoff,
  nextRevision,
  parseInstant,
  pathSummary,
  planRepairs,
  proposeIncident,
  setDeliveryEdit,
  setPublishAt,
  setRegionOutlet,
  setRestrictionLift,
  setRestrictionSpan,
  toIsoInZone,
  wallTime,
  type CampaignAnalysis,
  type ChildRef,
  type ImportResult,
  type PlanOptions,
  type RepairPlan,
} from '@cutrecall/engine';
import { backend, download, hashFile, type Integration } from './backend.ts';
import { HandoffPanel } from './HandoffPanel.tsx';
import type { GraphRun } from '../../../backend/service.ts';
import { failureMessage, type SessionApi } from './state.ts';
import { StatusLabel, issueUrl, when } from './views.tsx';

type S = SessionApi;

function Err({ msg }: { msg?: string }) {
  return msg ? <div className="banner hold" role="alert">{msg}</div> : null;
}

/* ------------------------------------------------------------------ Repair */

/** Download the repaired cut of each changed delivery as OpenTimelineIO, ready to open in an editor. */
export function CorrectedOtioButton({ plan }: { plan: RepairPlan }) {
  const [msg, setMsg] = useState('');
  const files = correctedTimelines(plan);
  if (!files.length) return null;
  return (
    <span className="row" data-testid="export-otio">
      <span className="small muted">Corrected timelines:</span>
      {files.map((f) => (
        <button key={f.editKey} className="btn subtle" data-testid={`export-otio-${f.deliveryIds[0]}`} title={`Repaired ${f.labels.join(', ')} as OpenTimelineIO`} onClick={() => {
          const r = downloadCorrected(plan, f.editKey);
          setMsg(`${r.fileName} downloaded${r.warnings.length ? `; check: ${r.warnings.join('; ')}` : ''}`);
        }}>{f.labels.join(' + ')} (.otio)</button>
      ))}
      {msg && <span className="small muted" data-testid="export-otio-result">{msg}</span>}
    </span>
  );
}

export function RepairPanel({ s, a, onPreview, previewOn, plan, opts, setOpts }: { s: S; a: CampaignAnalysis; onPreview: (on: boolean) => void; previewOn: boolean; plan: RepairPlan; opts: PlanOptions; setOpts: (o: PlanOptions) => void }) {
  const c = s.working!;
  const costs = { ...c.costModel, ...opts.costs };
  const delay = useMemo(() => planRepairs(c, { ...opts, mode: 'allow-rescheduling' }, a), [c, opts, a]);
  const holds = a.deliveries.filter((d) => d.status === 'hold' || d.status === 'takedown-required');
  const setCost = (k: keyof typeof costs, v: number) => setOpts({ ...opts, costs: { ...opts.costs, [k]: Math.max(0, v) } });
  const toggle = (list: readonly string[] | undefined, id: string) => (list?.includes(id) ? list.filter((x) => x !== id) : [...(list ?? []), id]);
  const handoff = () => {
    const lines = [`CutRecall editor handoff: ${c.label}`, `Plan: ${plan.solve.status} (${plan.solve.method}), edit cost ${plan.solve.cost}`, ''];
    for (const x of plan.chosen) {
      lines.push(`## ${x.label}`, x.description, `Covers: ${x.deliveries.join(', ')}`, `Prerequisites: ${x.prerequisites.join('; ') || 'none'}`, `Side effects: ${x.sideEffects.join('; ') || 'none'}`);
      for (const ch of x.changes) lines.push(`  - ${JSON.stringify(ch)}`);
      lines.push('');
    }
    lines.push('Re-export after editing: ' + plan.reExports.join(', '), '', 'This is a proposed edit list. It is not an export and does not change source media.');
    download(`cutrecall-handoff-${c.id}.txt`, lines.join('\n'), 'text/plain');
    download(`cutrecall-handoff-${c.id}.json`, JSON.stringify({ schema: 'cutrecall.handoff/1', plan: { status: plan.solve.status, method: plan.solve.method, cost: plan.solve.cost }, actions: plan.chosen.map((x) => ({ id: x.id, label: x.label, changes: x.changes, deliveries: x.deliveries })), reExports: plan.reExports }, null, 2));
  };
  return (
    <div className="panel" data-testid="repair-panel">
      <div className="row">
        <div className="control" role="radiogroup" aria-label="Planning mode">
          <label><input type="radio" name="mode" checked={(opts.mode ?? 'preserve-launch') === 'preserve-launch'} onChange={() => setOpts({ ...opts, mode: 'preserve-launch' })} /> Preserve launch times</label>
          <label><input type="radio" name="mode" checked={opts.mode === 'allow-rescheduling'} onChange={() => setOpts({ ...opts, mode: 'allow-rescheduling' })} /> Allow rescheduling</label>
        </div>
        <button className="btn primary" onClick={() => onPreview(!previewOn)} disabled={!plan.after} data-testid="preview-toggle"><Eye />{previewOn ? 'Hide preview' : 'Preview after repair'}</button>
        <button className="btn subtle" onClick={handoff} disabled={!plan.chosen.length}><Download />Download editor handoff</button>
        <CorrectedOtioButton plan={plan} />
      </div>
      {a.counts['takedown-required'] > 0 && <div className="banner warn small">Published files need a separate takedown or replacement. A repair preview only changes the proposed edit.</div>}
      {!holds.length && !plan.requirements.length ? (
        <div className="banner ok" style={{ marginTop: 8 }}>No prohibited occurrences under the current rules. Nothing to repair.</div>
      ) : (
        <div className="grid2" style={{ marginTop: 12 }}>
          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <div>
                <div className="small muted">Minimum {(opts.mode ?? 'preserve-launch') === 'preserve-launch' ? 'edit' : 'edit or schedule'} cost</div>
                <div className="cost" data-testid="plan-cost">{Number.isFinite(plan.solve.cost) ? plan.solve.cost : '—'}</div>
              </div>
              <span className={`badge ${plan.solve.status === 'optimal' ? '' : 'preview'}`} data-testid="plan-status">{plan.solve.status === 'optimal' ? 'Proven optimal' : plan.solve.status === 'best-found' ? 'Best found' : plan.solve.status === 'infeasible' ? 'Infeasible' : 'No plan found'} · {plan.solve.method}</span>
            </div>
            {(plan.solve.status === 'infeasible' || plan.solve.status === 'no-plan-found') && <div className="banner hold">{plan.solve.status === 'infeasible' ? 'No candidate exists for' : 'The search found no complete plan for'} {plan.solve.uncovered.length} occurrence(s). Unlock a delivery, allow rescheduling or add an approved alternate.</div>}
            <ol style={{ paddingLeft: 18 }} data-testid="plan-actions">
              {plan.chosen.map((x) => (
                <li key={x.id} style={{ marginBottom: 6 }}>
                  <strong>{x.label}</strong> <span className="badge">{x.category === 'schedule' ? 'schedule' : 'edit'} · {x.editCost}</span>
                  <div className="small">{x.description}</div>
                  {x.sideEffects.length > 0 && <div className="small muted">Side effects: {x.sideEffects.join('; ')}</div>}
                </li>
              ))}
            </ol>
            <dl className="small" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 8px' }}>
              <dt className="muted">Fresh exports</dt><dd style={{ margin: 0 }} data-testid="reexports">{plan.reExports.length}: {plan.reExports.map((x) => x.split(':')[1]).join(', ')}</dd>
              <dt className="muted">Re-approvals</dt><dd style={{ margin: 0 }}>{plan.reviews.length}</dd>
              <dt className="muted">After plan</dt><dd style={{ margin: 0 }}>{plan.after ? `${plan.after.holds.length} holds · ${plan.after.newViolations.length} new violations · ${plan.after.residual.length} need review` : '—'}</dd>
              <dt className="muted">Search</dt><dd style={{ margin: 0 }}>{plan.solve.nodes} nodes, {plan.candidates.length} candidates{plan.solve.limits.stoppedEarly ? ', stopped at limit' : ''}</dd>
            </dl>
            {plan.runnerUp && <p className="small"><strong>Runner-up:</strong> {plan.runnerUp.why}</p>}
            <p className="small muted">Cost units are relative editorial effort from the cost model below. They are not money or measured time. A previewed edit is not an export.</p>
          </div>
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Edit versus delay</h3>
            <table className="small">
              <thead><tr><th>Delivery</th><th>Hold</th><th>Delay to lift?</th></tr></thead>
              <tbody>
                {holds.map((d) => {
                  const r = delay.candidates.find((x) => x.id === `reschedule:${d.delivery.id}`);
                  return (
                    <tr key={d.delivery.id}>
                      <td>{d.delivery.label}</td>
                      <td className="tc">{d.affectedSpans.map(inclusiveLabel).join(', ')}</td>
                      <td>{d.published ? 'Already published' : r ? r.label : d.delivery.latestPublishAt ? 'not within allowed window' : 'fixed publication time'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <h3>Cost model</h3>
            <div className="row small">
              {(['sharedEdit', 'substitute', 'slip', 'trim', 'reschedule', 'reExport'] as const).map((k) => (
                <label key={k} className="row" style={{ gap: 4 }}>
                  {{ sharedEdit: 'Shared edit', substitute: 'Substitution', slip: 'Slip', trim: 'Trim', reschedule: 'Reschedule', reExport: 'Re-export' }[k]}
                  <input type="number" min={0} step={0.5} value={costs[k]} onChange={(e) => setCost(k, Number(e.target.value))} aria-label={`${{ sharedEdit: 'Shared edit', substitute: 'Substitution', slip: 'Slip', trim: 'Trim', reschedule: 'Reschedule', reExport: 'Re-export' }[k]} cost`} />
                </label>
              ))}
            </div>
            <h3>Lock deliveries</h3>
            <div className="row small">
              {c.deliveries.map((d) => (
                <label key={d.id}><input type="checkbox" checked={!!opts.locked?.includes(d.id)} onChange={() => setOpts({ ...opts, locked: toggle(opts.locked, d.id) })} /> {d.label}</label>
              ))}
            </div>
          </div>
        </div>
      )}
      {plan.candidates.length > 0 && (
        <details style={{ marginTop: 12 }}>
          <summary>All {plan.candidates.length} candidate repairs</summary>
          <div className="scroll-x">
            <table className="small">
              <thead><tr><th>Use</th><th>Candidate</th><th>Cost</th><th>Covers</th><th>Exports</th></tr></thead>
              <tbody>
                {plan.candidates.map((x) => (
                  <tr key={x.id}>
                    <td><input type="checkbox" aria-label={`Allow ${x.label}`} checked={!opts.excluded?.includes(x.id)} onChange={() => setOpts({ ...opts, excluded: toggle(opts.excluded, x.id) })} /></td>
                    <td>{plan.chosen.includes(x) ? '★ ' : ''}{x.label}</td>
                    <td className="tc">{x.editCost}</td>
                    <td className="tc">{x.covers.length}</td>
                    <td>{x.reExports.length}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Verify */

export function VerifyPanel({ s, a, deliveryId }: { s: S; a: CampaignAnalysis; deliveryId: string }) {
  const c = s.working!;
  const d = a.deliveries.find((x) => x.delivery.id === deliveryId);
  const [reviewer, setReviewer] = useState(d?.delivery.owner?.name ?? 'Reviewer');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  if (!d) return <div className="empty">Select a delivery.</div>;
  const b = s.bundle;
  const loadedKeys = new Set(c.edits.map((e) => editKey(e)));
  const bundled = (b?.timelines ?? []).filter((t) => t.editId === d.delivery.edit.id);
  const renders = b?.renders ?? [];
  const importCorrected = (file: string) => {
    if (!b) return;
    s.apply(x => importSampleRevision(x, b, file, d.delivery.id), `Import ${file} for ${d.delivery.label}`);
    setMsg('');
  };
  const onLocalRender = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true);
    setMsg('');
    try {
      const sha = await hashFile(f);
      s.apply((x) => attachRender(x, d.delivery.id, sha, f.name, 'local file', new Date().toISOString()), `Attach ${f.name} to ${d.delivery.label}`);
    } catch (e) {
      setMsg('Unable to hash the file on this device. ' + (e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const v = d.verification;
  return (
    <div className="panel grid2" data-testid="verify-panel">
      <div className="card">
        <h2><FileVideo /> {d.delivery.label}</h2>
        <p className="small">Attached render <strong className="tc">{d.delivery.render?.fileName ?? 'None'}</strong></p>
        <p className="small">Timeline <strong className="tc">{d.editKey}</strong>{a.index.edit(d.editKey)?.derivedFrom ? ` (derived: ${a.index.edit(d.editKey)!.derivedFrom!.change})` : ''}</p>
        <div className="row">
          <label className="small" htmlFor="tl-pick">Timeline</label>
          <select id="tl-pick" value="" onChange={(e) => e.target.value && importCorrected(e.target.value)} data-testid="timeline-pick">
            <option value="">Load a timeline revision…</option>
            {bundled.map((t) => <option key={t.file} value={t.file}>{t.file}{loadedKeys.has(`${t.editId}@${t.revision}`) ? ' (loaded)' : ''}</option>)}
          </select>
        </div>
        <div className="row" style={{ marginTop: 8 }}>
          <label className="small" htmlFor="render-pick">Render</label>
          <select id="render-pick" value="" onChange={(e) => { const r = renders.find((x) => x.file === e.target.value); if (r) s.apply((x) => attachRender(x, d.delivery.id, r.sha256, r.file, 'sample', new Date().toISOString()), `Attach ${r.file} to ${d.delivery.label}`); }} data-testid="render-pick">
            <option value="">Attach a sample render…</option>
            {renders.map((r) => <option key={r.file} value={r.file}>{r.file}</option>)}
          </select>
          <label className="btn subtle file-picker">
            Hash a local file…
            <input className="sr-only" aria-label="Hash a local file" disabled={busy} type="file" accept="video/*,.mov,.mxf,.mp4" onChange={e => { void onLocalRender(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {busy && <span className="small">hashing on this device…</span>}
        </div>
        <p className="small muted">Local files are hashed with SHA-256 in your browser. The file is never uploaded.</p>
        <Err msg={msg} />
      </div>
      <div className="card" data-testid="verification">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h3 style={{ marginTop: 0 }}>Verification</h3>
          <span className={`status ${v.ok ? 'ok' : v.state === 'stale' ? 'hold' : 'wait'}`} data-testid="verification-label"><span className="ico" aria-hidden>{v.ok ? '✓' : v.state === 'stale' ? '!' : '…'}</span>{v.label}</span>
        </div>
        <p className="small">{v.message}</p>
        <ul className="small" style={{ paddingLeft: 18 }}>{v.evidence.map((x, i) => <li key={i}>{x}</li>)}</ul>
        {v.state === 'stale' && d.delivery.render && <StaleDetail a={a} sha={d.delivery.render.artifactSha256} />}
        {d.delivery.render && <PerceptualCheck a={a} sha={d.delivery.render.artifactSha256} />}
        <h3>Approval</h3>
        {d.approvals.valid.map((x) => <div key={x.id} className="small">✓ {x.scope} approved by {x.reviewer.name} at {x.at}</div>)}
        {d.approvals.expired.map((x) => <div key={x.approval.id} className="small muted">Expired: {x.approval.reviewer.name}: {x.reasons.join('; ')}</div>)}
        <div className="row" style={{ marginTop: 8 }}>
          <input type="text" aria-label="Reviewer name" value={reviewer} onChange={(e) => setReviewer(e.target.value)} />
          <button
            className="btn primary"
            disabled={busy || d.published || !reviewer.trim()}
            data-testid="approve"
            onClick={() => {
              const opened = a.campaignDigest;
              s.apply((x) => approve(x, d.delivery.id, { name: reviewer || 'Reviewer' }, 'picture', new Date().toISOString(), opened), `Approve ${d.delivery.label}`);
            }}
          >
            Approve picture
          </button>
        </div>
        <p className="small muted">Approval is refused unless the render is verified against the current timeline and no hold or review is open. It binds the exact timeline, render, schedule and findings you see.</p>
      </div>
    </div>
  );
}

function PerceptualCheck({ a, sha }: { a: CampaignAnalysis; sha: string }) {
  const c = a.index.campaign;
  const rep = c.mediaReports.find((r) => r.sha256 === sha);
  const r = c.restrictions[0];
  const srcSha = r ? c.assets.find((x) => x.id === r.asset.id && x.revision === r.asset.revision)?.sha256 : undefined;
  const src = c.mediaReports.find((m) => m.sha256 === srcSha);
  const res = useMemo(() => (rep?.dhash && src?.dhash && r ? alignSequences(src.dhash.slice(r.span.start, r.span.end), rep.dhash) : null), [rep, src, r]);
  if (!res || !r) return null;
  const aligned = res.runs.filter((x) => x.confidence === 'aligned');
  return (
    <details className="small" style={{ marginTop: 6 }} data-testid="perceptual">
      <summary>Perceptual search (dHash, ≤ {res.thresholds.maxDistance} bits): {aligned.length ? `similar to restricted frames at ${aligned.map((x) => `${x.target.start}–${x.target.end - 1} (${x.direction})`).join(', ')}` : 'no aligned match'}</summary>
      <p className="muted">Evidence type: perceptual similarity from the local media report, independent of the timeline. {res.note} Measured on known variants in docs/measurements/fingerprint.json; a 10% crop defeats it.</p>
    </details>
  );
}

function StaleDetail({ a, sha }: { a: CampaignAnalysis; sha: string }) {
  const rep = a.index.campaign.mediaReports.find((r) => r.sha256 === sha);
  const r = a.index.campaign.restrictions[0];
  if (!rep || !r) return null;
  const assetSha = a.index.campaign.assets.find((x) => x.id === r.asset.id && x.revision === r.asset.revision)?.sha256;
  const src = a.index.campaign.mediaReports.find((m) => m.sha256 === assetSha);
  if (!src) return null;
  const restricted = new Map<string, number>();
  for (let f = r.span.start; f < r.span.end; f++) if (src.frameHashes[f]) restricted.set(src.frameHashes[f]!, f);
  const hits = rep.frameHashes.map((h, i) => [i, restricted.get(h)] as const).filter(([, f]) => f !== undefined);
  if (!hits.length) return <p className="small">The old file contains no restricted frames, but it is still not the render of the current timeline.</p>;
  return (
    <div className="banner hold small" data-testid="stale-detail">
      Decoded pixels of this file still show {r.asset.id} frames {hits[0]![1]}–{hits[hits.length - 1]![1]} at output {hits[0]![0]}–{hits[hits.length - 1]![0]}. The hold stays open.
    </div>
  );
}

/* ------------------------------------------------------------------ Challenge */

export function ChallengePanel({ s, a }: { s: S; a: CampaignAnalysis }) {
  const c = s.working!;
  const [did, setDid] = useState(c.deliveries[0]?.id ?? '');
  const d = c.deliveries.find((x) => x.id === did);
  const init = d ? wallTime(parseInstant(d.publishAt), d.zone) : { date: '2026-12-20', time: '17:30:00' };
  const [date, setDate] = useState(init.date);
  const [time, setTime] = useState(init.time);
  const [choice, setChoice] = useState<number | null>(null);
  useEffect(() => { setChoice(null); }, [date, time, did]);
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [target, setTarget] = useState<string>('__new');
  const [newName, setNewName] = useState('Judge cut');
  const [msg, setMsg] = useState('');
  const zone = d?.zone ?? c.zone;
  const res = useMemo(() => {
    try {
      return localToInstant(date, time.length === 5 ? `${time}:00` : time, zone);
    } catch (e) {
      return { kind: 'nonexistent' as const, message: (e as Error).message };
    }
  }, [date, time, zone]);
  // Clip names and paths come from the file. A plain object would resolve "constructor" or "toString" to a built-in, so identities live in an object with no prototype.
  const confirmed = useMemo(() => {
    const out: Record<string, ChildRef> = Object.create(null);
    for (const [k, v] of Object.entries(mapping)) {
      if (v) out[k] = v.startsWith('sha:') ? { kind: 'artifact', sha256: v.slice(4) } : { kind: 'asset', id: v.split('@')[0]!, revision: Number(v.split('@')[1]) };
    }
    return out;
  }, [mapping]);
  const editId = target === '__new' ? `judge-${newName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'cut'}` : c.deliveries.find((x) => x.id === target)?.edit.id ?? 'judge';
  const imported: ImportResult | null = useMemo(() => {
    if (!file) return null;
    try {
      return importOtio(file.text, { editId, revision: nextRevision(c, editId), label: newName, confirmed });
    } catch (e) {
      return { ok: false, warnings: [], errors: [{ code: 'import.failed', severity: 'error', path: '', message: `This file could not be imported: ${(e as Error).message}` }] };
    }
  }, [file, editId, c, newName, confirmed]);
  const unresolved = imported?.ok ? [...new Set(imported.edits.flatMap((e) => e.placements.filter((p) => p.child.kind === 'unresolved').map((p) => (p.child as { ref: string }).ref)))] : [];
  const r = c.restrictions[0];
  const scenario = (name: string) => {
    if (!r) return;
    if (name === 'adjacent') s.apply((x) => setRestrictionSpan(x, r.id, 240, 252), 'Adjacent control: restriction 240–251');
    if (name === 'nooverlap') s.apply((x) => setRestrictionSpan(x, r.id, 0, 12), 'No-overlap case: restriction 0–11');
    if (name === 'early-bts') s.apply((x) => setPublishAt(x, 'bts', '2026-12-20T12:29:59Z'), 'Behind the scenes one second before lift');
    if (name === 'stale' && s.bundle) {
      const res2 = importBundledTimeline(s.bundle, 'launch-v2.otio');
      if (res2.ok) s.apply((x) => setDeliveryEdit(x.edits.some((e) => editKey(e) === editKey(res2.root)) ? x : addEdits(x, res2.edits), 'launch', res2.root), 'Stale-export trap: launch-v2 timeline with launch-v1.mp4');
    }
  };
  return (
    <div className="panel" data-testid="challenge-panel">
      <div className="banner info small">Test a scenario or import a cut. Use Return to saved to discard the simulation. Jira work items stay unchanged.</div>
      <div className="grid2">
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Scenarios</h3>
          <div className="row">
            {c.id === 'sample-livery-reveal' && (
              <>
                <button className="btn" onClick={() => scenario('adjacent')}>Adjacent-range control</button>
                <button className="btn" onClick={() => scenario('stale')} data-testid="scenario-stale">Stale-export trap</button>
                <button className="btn" onClick={() => scenario('early-bts')}>BTS at 12:29:59 UTC</button>
              </>
            )}
            <button className="btn" onClick={() => scenario('nooverlap')}>No-overlap case</button>
          </div>
          <h3>Publication time</h3>
          <div className="row">
            <select aria-label="Delivery" value={did} onChange={(e) => { setDid(e.target.value); const nd = c.deliveries.find((x) => x.id === e.target.value); if (nd) { const w = wallTime(parseInstant(nd.publishAt), nd.zone); setDate(w.date); setTime(w.time); } }}>
              {c.deliveries.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
            </select>
            <input type="date" aria-label="Date" value={date} onChange={(e) => setDate(e.target.value)} />
            <input type="time" step={1} aria-label="Time" value={time} onChange={(e) => setTime(e.target.value)} />
            <span className="small muted">{zone}</span>
          </div>
          <div className="small" style={{ margin: '6px 0' }}>
            {res.kind === 'ok' && <>= {describeInstant(res.instant, 'UTC').utc}</>}
            {res.kind === 'nonexistent' && <span className="banner warn">{res.message}</span>}
            {res.kind === 'ambiguous' && (
              <span className="banner warn">
                Ambiguous local time. Choose the offset:{' '}
                {res.options.map((o, i) => <label key={o.offset}><input type="radio" name="ambiguous-offset" checked={choice === i} onChange={() => setChoice(i)} /> {o.offset}</label>)}
              </span>
            )}
          </div>
          <button
            className="btn primary"
            disabled={res.kind === 'nonexistent' || (res.kind === 'ambiguous' && choice === null) || !d}
            onClick={() => {
              const inst = res.kind === 'ok' ? res.instant : res.kind === 'ambiguous' && choice !== null ? res.options[choice]!.instant : null;
              if (inst !== null && d) s.apply((x) => setPublishAt(x, d.id, toIsoInZone(inst, d.zone)), `Move ${d.label} to ${toIsoInZone(inst, d.zone)}`);
            }}
            data-testid="apply-time"
          >
            Apply time
          </button>
          {d && (
            <>
              <h3>Region and outlet</h3>
              <div className="row">
                <input type="text" aria-label="Region" key={'region' + did + d.region} defaultValue={d.region} id="rg" style={{ width: 70 }} />
                <input type="text" aria-label="Outlet" key={'outlet' + did + d.outlet} defaultValue={d.outlet} id="ol" style={{ width: 120 }} />
                <button className="btn" onClick={() => s.apply((x) => setRegionOutlet(x, d.id, (document.getElementById('rg') as HTMLInputElement).value, (document.getElementById('ol') as HTMLInputElement).value), `Region/outlet for ${d.label}`)}>Apply</button>
              </div>
            </>
          )}
          {r && (
            <>
              <h3>Restriction lift</h3>
              <div className="row small">
                <span className="tc">{r.before ? describeInstant(parseInstant(r.before), c.zone).local : 'none'}</span>
                <button className="btn subtle" disabled={!r.before} onClick={() => r.before && s.apply((x) => setRestrictionLift(x, r.id, toIsoInZone(parseInstant(r.before!) + 15 * 60_000, c.zone)), 'Lift +15 min')}>+15 min</button>
                <button className="btn subtle" disabled={!r.before} onClick={() => r.before && s.apply((x) => setRestrictionLift(x, r.id, toIsoInZone(parseInstant(r.before!) - 15 * 60_000, c.zone)), 'Lift −15 min')}>−15 min</button>
              </div>
            </>
          )}
        </div>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Import an unfamiliar timeline</h3>
          <p className="small muted">Any OpenTimelineIO JSON file. No CutRecall metadata is required; unknown media must be mapped before it counts.</p>
          <input type="file" accept=".otio,.json" aria-label="OTIO file" data-testid="otio-file" onChange={async e => {
            const f = e.target.files?.[0];
            if (!f) return;
            e.target.value = '';
            setFile(null);
            setMapping({});
            setMsg('');
            if (f.size > 10 * 1024 * 1024) return setMsg('Choose an OTIO file up to 10 MB.');
            try { setFile({ name: f.name, text: await f.text() }); }
            catch { setMsg('Unable to read that timeline. Choose the file again.'); }
          }} />
          {imported && !imported.ok && <Err msg={imported.errors.map((x) => `${x.path || 'file'}: ${x.message}`).join('; ')} />}
          {imported?.ok && (
            <div className="small" data-testid="import-preview">
              <p>
                <strong>{file!.name}</strong>: {imported.summary.duration} frames at {imported.summary.rate} fps · {imported.summary.tracks} tracks · {imported.summary.clips} clips · {imported.summary.gaps} gaps · {imported.summary.transitions} transitions · {imported.summary.nestedStacks} nested · {Object.entries(imported.summary.effects).map(([k, v]) => `${v} ${k}`).join(', ') || 'no effects'}
              </p>
              {imported.warnings.filter((w) => w.severity !== 'info').length > 0 && (
                <details open>
                  <summary>{imported.warnings.filter((w) => w.severity !== 'info').length} item(s) need review</summary>
                  <ul>{imported.warnings.filter((w) => w.severity !== 'info').map((w, i) => <li key={i}>{w.message}</li>)}</ul>
                </details>
              )}
              {unresolved.map((u) => (
                <div key={u} className="row">
                  <span className="tc">{u}</span>
                  <select aria-label={`Identity for ${u}`} value={Object.prototype.hasOwnProperty.call(mapping, u) ? mapping[u] : ''} onChange={(e) => setMapping({ ...mapping, [u]: e.target.value })}>
                    <option value="">Review required (unmapped)</option>
                    {c.assets.map((x) => <option key={x.id} value={`${x.id}@${x.revision}`}>{x.label}</option>)}
                    {c.manifests.map((m) => <option key={m.sha256} value={`sha:${m.sha256}`}>render {m.artifactId}</option>)}
                  </select>
                </div>
              ))}
              <div className="row" style={{ marginTop: 6 }}>
                <select aria-label="Target delivery" value={target} onChange={(e) => setTarget(e.target.value)}>
                  <option value="__new">New delivery…</option>
                  {c.deliveries.map((x) => <option key={x.id} value={x.id}>Replace timeline of {x.label}</option>)}
                </select>
                {target === '__new' && <input type="text" aria-label="New delivery name" value={newName} onChange={(e) => setNewName(e.target.value)} />}
                <button
                  className="btn primary"
                  data-testid="confirm-import"
                  onClick={() => {
                    if (!imported.ok) return;
                    if (target === '__new') {
                      const pub = c.deliveries[0]?.publishAt ?? new Date().toISOString();
                      s.apply((x) => addDelivery(addEdits(x, imported.edits), { id: editId, label: newName, edit: { id: imported.root.id, revision: imported.root.revision }, publishAt: pub, zone: x.zone, region: x.deliveries[0]?.region ?? 'GLOBAL', outlet: 'web' }), `Import ${file!.name} as ${newName}`);
                    } else s.apply((x) => setDeliveryEdit(addEdits(x, imported.edits), target, imported.root), `Import ${file!.name} into ${target}`);
                    setFile(null);
                    setMapping({});
                  }}
                >
                  Confirm import
                </button>
              </div>
            </div>
          )}
          <Err msg={msg} />
          <h3>Results now</h3>
          <ul className="plain small">{a.deliveries.map((x) => <li key={x.delivery.id}><StatusLabel d={x} /> {x.delivery.label}: {x.headline}</li>)}</ul>

        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Atlassian */

interface CheckResult { at: string; checks: Record<string, { status: 'verified' | 'failed'; detail: string }> }

export function AtlassianPanel({ s, a, plan, opts, siteUrl, integrations, setIntegrations, inspect }: { inspect: (id: string) => void; s: S; a: CampaignAnalysis; plan: RepairPlan; opts: PlanOptions; siteUrl?: string; integrations: Record<string, Integration>; setIntegrations: Dispatch<SetStateAction<Record<string, Integration>>> }) {
  const c = s.working!;
  const local = backend.kind === 'local';
  const [check, setCheck] = useState<CheckResult | null>(null);
  const [issueKey, setIssueKey] = useState(c.campaignIssueKey ?? '');
  const [graph, setGraph] = useState<GraphRun | null>(null);
  const [manual, setManual] = useState<Handoff | null>(null);
  const [review, setReview] = useState<{ previous: string | null; next: string; issueKey: string } | null>(null);
  const [mapKey, setMapKey] = useState('');
  const [mapDel, setMapDel] = useState(c.pendingDeliveries?.[0]?.id ?? c.deliveries[0]?.id ?? '');
  useEffect(() => { setReview(null); setMapped(''); }, [mapKey, mapDel, s.saved?.revision]);
  const [projects, setProjects] = useState<{ key: string; name: string; issueTypes: { id: string; name: string; required: string[] }[] }[] | null>(null);
  const [proj, setProj] = useState('');
  const [type, setType] = useState('');
  const [accounts, setAccounts] = useState<Record<string, { accountId: string; displayName: string }[]>>({});
  const [assignees, setAssignees] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<{ proposal: ReturnType<typeof proposeIncident>; revision: number } | null>(null);
  const [result, setResult] = useState<{ results: { role: string; summary: string; outcome: string; key?: string; detail: string }[]; links: { from: string; to: string; outcome: string }[] } | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');
  const [mapped, setMapped] = useState('');
  useEffect(() => { setPreview(null); setResult(null); setAccounts({}); setAssignees({}); }, [a.campaignDigest, s.saved?.revision, proj, type]);
  const localProposal = useMemo(() => proposeIncident(c, a, plan, 'local-preview'), [c, a, plan]);
  // One backend operation at a time. The ref closes the gap before the busy state reaches the screen.
  const running = useRef(false);
  const latestSaved = useRef(s.saved);
  latestSaved.current = s.saved;
  const run = async <T,>(label: string, f: () => Promise<{ ok: true; data: T } | { ok: false; error: string; code: string }>, then: (d: T) => void) => {
    if (running.current) return;
    running.current = true;
    setBusy(label);
    setErr('');
    try {
      const r = await f();
      if (r.ok) {
        try { then(r.data); } catch (e) { setErr(`${label}: the answer could not be read (${(e as Error).message}). Try again.`); }
      } else {
        if (label === 'Recheck before preview') {
          setGraph(null);
          setIntegrations(previous => ({ ...previous, teamworkGraph: 'unverified' }));
        }
        setErr(`${label}: ${failureMessage(r)}`);
      }
    } finally {
      running.current = false;
      setBusy('');
    }
  };
  const ensureSaved = async () => {
    if (!s.dirty) return true;
    setErr('Save your changes first: Jira work is created from the saved revision, which the server re-checks.');
    return false;
  };
  const chosenType = projects?.find(p => p.key === proj)?.issueTypes.find(t => t.id === type);
  const owners = [...new Set(preview?.proposal.issues.flatMap(i => i.assignee ? [i.assignee.name] : []) ?? [])];
  const currentGraph = graph && issueKey === graph.campaignIssue && graph.revision === s.saved?.revision &&
    graph.comparison.baselineDigest === s.saved.digest &&
    [graph.comparison.baselineDigest, graph.comparison.projectedDigest].includes(a.campaignDigest) ? graph : null;
  const shown = currentGraph?.comparison ?? (manual?.projectedDigest === a.campaignDigest ? manual : null);
  const canApply = currentGraph && shown && !s.dirty && shown.projectedDigest !== a.campaignDigest;
  const applyGraph = () => {
    if (!currentGraph || !canApply || currentGraph.truncated) return;
    if (busy) return;
    void run('Recheck before preview', () => backend.call<{ digest: string }>('confirmGraphPreview', { reference: currentGraph.reference }), result => {
      if (result.digest !== currentGraph.comparison.projectedDigest) {
        setErr('The comparison changed. Read linked work again.');
        return;
      }
      s.apply(x => projectLinks(x, currentGraph.delta, currentGraph.campaignIssue), `Preview linked work for ${issueKey}`, {
        reference: currentGraph.reference, decisionDigest: currentGraph.decisionDigest, at: currentGraph.at,
      });
    });
  };
  const readGraph = async () => {
    if (!s.saved || s.dirty) return;
    const started = s.saved;
    setGraph(null);
    setIntegrations(previous => ({ ...previous, teamworkGraph: 'unverified' }));
    await run('Teamwork Graph', () => backend.call<GraphRun>('refreshGraph', {
      issueKey, campaignId: c.id, expectedRevision: started.revision, digest: started.digest,
    }), g => {
      // A read of an earlier revision cannot vouch for the one saved since.
      if (latestSaved.current?.revision !== started.revision || latestSaved.current?.digest !== started.digest) {
        setErr('Teamwork Graph: the saved revision changed while the read was running. Read linked work again.');
        return;
      }
      setGraph(g);
      const verified = !g.truncated && !!g.returnedKeys.length && g.comparison.mapped.length > 0 &&
        g.comparison.mapped.every(d => !!d.category);
      setIntegrations(previous => ({ ...previous, teamworkGraph: verified ? 'verified' : 'unverified' }));
    });
  };
  return (
    <div className="panel" data-testid="atlassian-panel">
      {local && (
        <div className="banner warn small" data-testid="local-banner">
          <div>
            <strong>Local preview.</strong> Jira, Teamwork Graph and Rovo are disconnected here, and nothing below writes to Atlassian. To connect: install CutRecall on a Jira Cloud site (<span className="tc">forge deploy</span> then <span className="tc">forge install</span>), grant the scopes <span className="tc">read:jira-work, write:jira-work, read:jira-user, read:graph:issue:jira, read:graph:issue-status:jira, write:app-data:jira, storage:app</span>, and open Apps → CutRecall.
          </div>
        </div>
      )}
      {shown && <HandoffPanel comparison={shown} graph={currentGraph ?? undefined} siteUrl={siteUrl}
        apply={canApply ? applyGraph : undefined} inspect={shown.projectedDigest === a.campaignDigest ? inspect : undefined} />}
      <div className="grid2">
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Platform check</h3>
          <div className="row">
            {Object.entries(integrations).map(([k, v]) => <span key={k} className={`pill ${v}`} data-testid={`int-${k}`}>{k}: {v}</span>)}
          </div>
          <button className="btn" disabled={local || !!busy} style={{ marginTop: 8 }} onClick={() => run('Platform check', () => backend.call<CheckResult>('platformCheck'), (d) => { setCheck(d); setIntegrations(previous => ({ ...previous, jira: d.checks['jira']?.status ?? 'failed', teamworkGraph: d.checks['teamworkGraph']?.status === 'failed' ? 'failed' : (previous['teamworkGraph'] ?? 'unverified'), storage: d.checks['storage']?.status ?? 'failed' })); })}>
            Run live check
          </button>
          {check && <ul className="small" role="status">{Object.entries(check.checks).map(([k, v]) => <li key={k}><strong>{k}</strong> {v.status}: {v.detail}</li>)}</ul>}

          {!local && <p className="small muted">An echo tests connectivity only. Read a mapped work item to verify graph data. Review the agent’s answer in Rovo.</p>}
          {!local && <p className="small">For saved Rovo questions, use campaign <code>{c.id}</code> and revision <b>{s.saved?.revision}</b>.</p>}
          <h3>Check linked deliveries</h3>
          <div className="row">
            <input type="text" aria-label="Campaign work item key" placeholder="LIV-1" value={issueKey} disabled={!!busy} onChange={(e) => { setIssueKey(e.target.value.toUpperCase()); setGraph(null); if (!local) setIntegrations(previous => ({ ...previous, teamworkGraph: 'unverified' })); }} />
            <button className="btn primary" disabled={local || !issueKey || !!busy || !s.saved || s.dirty} onClick={readGraph} data-testid="graph-refresh">
              Read linked work
            </button>
          </div>
          <p className="small muted">Curated query <span className="tc">jiraWorkItemHierarchy</span>, run as you. Jira confirms which items are linked or children; parents and blockers are left out. Results are permission-filtered: an empty result means “empty or not permitted”, never “no deliveries”.</p>
          {!local && s.dirty && <p className="small">Save or discard the preview before reading linked work again.</p>}
          {!local && busy && <p className="small" role="status">{busy}…</p>}
          {!local && <Err msg={err} />}
          <h3>Map a work item to a delivery</h3>
          <div className="row">
            <input type="text" aria-label="Work item key" placeholder="LIV-5" value={mapKey} onChange={(e) => setMapKey(e.target.value.toUpperCase())} />
            <select aria-label="Delivery to map" value={mapDel} onChange={(e) => setMapDel(e.target.value)}>
              {[...(c.pendingDeliveries ?? []), ...c.deliveries].map((d) => <option key={d.id} value={d.id}>{d.label}{c.pendingDeliveries?.some((p) => p.id === d.id) ? ' (not yet in campaign)' : ''}</option>)}
            </select>
            <button
              className="btn"
              disabled={!!busy || (!local && s.dirty) || !mapDel || !/^[A-Z][A-Z0-9_]+-\d+$/.test(mapKey)}
              data-testid="manual-link"
              onClick={async () => {
                setMapped('');
                if (!local) {
                  setGraph(null);
                  setIntegrations(previous => ({ ...previous, teamworkGraph: 'unverified' }));
                  const request = { ...s.target, issueKey: mapKey, deliveryId: mapDel };
                  await run('Review mapping', () => backend.call<{ previous: string | null; next: string }>('reviewMapping', request),
                    data => setReview({ ...data, issueKey: mapKey }));
                } else {
                  const next = linkDelivery(c, mapDel, mapKey, 'manual');
                  const check = compareHandoff(c, next, [{ item: { key: mapKey, ari: '' }, deliveryId: mapDel }]);
                  if (s.apply(() => next, `Manual link ${mapKey} → ${mapDel} (local preview)`)) setManual(check);
                }
              }}
            >
              {local ? 'Link manually (fallback)' : 'Review mapping'}
            </button>
          </div>
          {review && review.issueKey === mapKey && review.next === mapDel && <div className="banner warn small">
            <div><strong>{mapKey}</strong> · {review.previous ?? 'Unmapped'} → {review.next}
              <p>This changes which delivery the Jira release gate checks. A pending delivery stays blocked until linked and saved.</p>
              <button className="btn" disabled={!!busy || s.dirty} onClick={() => run('Save mapping', () =>
                backend.call('setMapping', { ...s.target, issueKey: mapKey, deliveryId: mapDel, previous: review.previous }), () => {
                  setReview(null);
                  setGraph(null);
                  setIntegrations(previous => ({ ...previous, teamworkGraph: 'unverified' }));
                  setMapped(`Saved mapping for ${mapKey}. Read linked work to check the campaign.`);
                })}>Confirm mapping</button>
              <button className="btn subtle" onClick={() => setReview(null)}>Cancel</button>
              {review.previous !== null && <p>
                <button className="btn subtle" disabled={!!busy || s.dirty} onClick={() => run('Retire mapping', () =>
                  backend.call('retireMapping', { ...s.target, issueKey: mapKey, previous: review.previous }), () => {
                    setReview(null);
                    setGraph(null);
                    setIntegrations(previous => ({ ...previous, teamworkGraph: 'unverified' }));
                    setMapped(`Retired the mapping for ${mapKey}. The release gate no longer checks it.`);
                  })}>Retire the current mapping</button>
                {' '}Instead of changing it: the release gate stops checking {mapKey}, and the work item can be mapped again later.
              </p>}
            </div>
          </div>}
          {mapped && <div className="banner ok small" role="status">{mapped}</div>}
          <p className="small muted">{local ? 'Manual links are labeled as manual. They are not Teamwork Graph results.' : 'A mapping binds the Jira item to this project. A pending delivery needs a graph read and a saved preview before the configured release gate can allow publication.'}</p>
        </div>
        <div className="card">
          <h3 style={{ marginTop: 0 }}>Create Jira work</h3>
          <p className="small muted">Dry run first. Nothing is written until you confirm. Re-running is safe: every item has an idempotency key and a search token.</p>
          <div className="scroll-x">
            <table className="small" data-testid="dry-run">
              <thead><tr><th>Role</th><th>Summary</th><th>Owner</th><th>Links</th></tr></thead>
              <tbody>
                {(preview?.proposal ?? localProposal).issues.map((i) => (
                  <tr key={i.idempotencyKey}><td>{i.role}</td><td>{i.summary}</td><td>{i.assignee?.name ?? '—'}</td><td>{[...(i.parentRole ? ['recall'] : []), ...i.linkTo].join(', ') || '—'}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small">Expected writes: {(preview?.proposal ?? localProposal).expectedWrites}. Unassigned work items: {(preview?.proposal ?? localProposal).issues.filter(i => !i.assignee || !(assignees[i.assignee.name] || i.assignee.accountId)).length}.</p>
          {!local && (
            <>
              <div className="row">
                <button className="btn" disabled={!!busy} onClick={() => run('List projects', () => backend.call<typeof projects>('listProjects'), (p) => setProjects(p))}>Choose test project…</button>
                {projects && (
                  <>
                    <select disabled={!!busy} aria-label="Project" value={proj} onChange={(e) => { setProj(e.target.value); setType(''); }}>
                      <option value="">Project…</option>
                      {projects.map((p) => <option key={p.key} value={p.key}>{p.key} · {p.name}</option>)}
                    </select>
                    <select disabled={!!busy} aria-label="Issue type" value={type} onChange={(e) => setType(e.target.value)}>
                      <option value="">Issue type…</option>
                      {projects.find((p) => p.key === proj)?.issueTypes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                  </>
                )}
              </div>
              {chosenType && <p className="small">{proj} · {chosenType.name} · Required fields {chosenType.required.join(', ') || 'none'}</p>}
              {preview && chosenType && owners.map(name => <div className="row small" key={name}>
                <span>{name}</span>
                <button className="btn subtle" disabled={!!busy || !!result} onClick={() => run('Find assignable users', () =>
                  backend.call<typeof accounts[string]>('assignable', { projectKey: proj, query: name }),
                  users => setAccounts(prev => ({ ...prev, [name]: users })))}>Find Jira users</button>
                {accounts[name]?.length === 0 ? <span>No matches · Unassigned</span> :
                  <select disabled={!!busy || !!result} aria-label={`Jira account for ${name}`} value={assignees[name] ?? ''}
                    onChange={e => setAssignees({ ...assignees, [name]: e.target.value })}>
                    <option value="">Unassigned</option>
                    {accounts[name]?.map(user => <option key={user.accountId} value={user.accountId}>{user.displayName} · {user.accountId.slice(-6)}</option>)}
                  </select>}
              </div>)}
              <div className="row" style={{ marginTop: 8 }}>
                <button className="btn" disabled={!!busy || !s.saved || !chosenType} onClick={async () => { if (await ensureSaved()) run('Server dry run', () => backend.call<{ proposal: ReturnType<typeof proposeIncident>; revision: number }>('previewIncident', { ...s.target, planOptions: opts }), setPreview); }}>Server dry run</button>
                <button
                  className="btn primary"
                  disabled={!!busy || !preview?.proposal.issues.length || !proj || !type || s.dirty || preview.revision !== s.saved?.revision || preview.proposal.incidentRevision !== localProposal.incidentRevision}
                  data-testid="commit-jira"
                  onClick={() => run('Create Jira work', () => backend.call<NonNullable<typeof result>>('commitIncident', { ...s.target, expectedRevision: preview!.revision, incidentRevision: preview!.proposal.incidentRevision, projectKey: proj, issueTypeId: type, assignees, planOptions: opts }), setResult)}
                >
                  {result ? 'Run again (retry-safe)' : `Confirm: create ${preview?.proposal.issues.length ?? ''} work items in ${proj || '…'}`}
                </button>
              </div>
            </>
          )}

          {result && (
            <div className="small" data-testid="jira-result">
              <table>
                <thead><tr><th>Outcome</th><th>Work item</th><th>Summary</th><th>Detail</th></tr></thead>
                <tbody>
                  {result.results.map((r, i) => (
                    <tr key={i}><td>{r.outcome}</td><td>{r.key ? <a href={issueUrl(siteUrl, r.key)} target="_top" rel="noopener">{r.key}</a> : '—'}</td><td>{r.summary}</td><td>{r.detail}</td></tr>
                  ))}
                </tbody>
              </table>
              {(() => {
                const count = (outcome: string) => result.links.filter((l) => l.outcome === outcome).length;
                const [linked, waiting, failed] = [count('linked'), count('retry'), result.links.filter((l) => l.outcome !== 'linked' && l.outcome !== 'retry').length];
                return <div role="status">{linked} {linked === 1 ? 'link' : 'links'} created{waiting ? `, ${waiting} waiting for a retry` : ''}{failed ? `, ${failed} failed` : ''}.{waiting || failed ? ' Run again to finish; nothing is created twice.' : ''}</div>;
              })()}
              <p className="muted">A completed editing ticket does not lift a hold. Only a verified export and a current approval do.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ Lineage */

export function LineagePanel({ a, inspect }: { a: CampaignAnalysis; inspect: (id: string, frame: number) => void }) {
  const c = a.index.campaign;
  const children = new Map<string, string[]>();
  for (const m of c.manifests) for (const p of m.parents) children.set(p.artifactId, [...(children.get(p.artifactId) ?? []), m.artifactId]);
  const roots = c.manifests.filter((m) => m.parents.length === 0 && (children.get(m.artifactId)?.length ?? 0) > 0);
  const byRender = new Map(a.deliveries.filter((d) => d.delivery.render).map((d) => [c.manifests.find((m) => m.sha256 === d.delivery.render!.artifactSha256)?.artifactId, d]));
  const Node = ({ id, depth }: { id: string; depth: number }) => {
    const d = byRender.get(id);
    return (
      <li className="branch">
        {d ? <button className="lineage-item" onClick={() => inspect(d.delivery.id, d.affectedSpans[0]?.start ?? 0)}>
          <span><b>{d.delivery.label}</b><small className="tc">{id} · generation {depth + 1}</small></span><StatusLabel d={d} /><ArrowRight />
        </button> : <div className="lineage-item"><GitBranch /><b>{id}</b><small>Intermediate render · generation {depth + 1}</small></div>}
        {depth < 64 && (children.get(id) ?? []).length > 0 && <ul className="plain">{[...new Set(children.get(id)!)].map(k => <Node key={k} id={k} depth={depth + 1} />)}</ul>}
      </li>
    );
  };
  const gen = a.deliveries.flatMap((d) => d.violations.filter((f) => f.path.some((s) => s.viaArtifact)).map((f) => ({ d, f })));
  return (
    <div className="panel" data-testid="lineage-panel">
      {roots.length === 0 && <div className="empty">No re-imported renders in this campaign. Load the Harbour Lights sample to see Generational Recall.</div>}
      {roots.length > 0 && (
        <>
          <div className={`banner ${gen.length ? 'hold' : 'info'}`} data-testid="generational-headline">
            {gen.length ? `${new Set(gen.map((x) => x.d.delivery.id)).size} independently exported deliveries still contain the restricted frames through re-imported renders.` : 'No prohibited derived matches were found. Check unresolved media separately.'}
          </div>
          <div className="grid2">
            <div className="card">
              <h2>Export lineage</h2><p className="small muted">Select a delivery to inspect its frame path.</p>
              <ul className="plain">{roots.map((r) => <Node key={r.artifactId} id={r.artifactId} depth={0} />)}</ul>
            </div>
            <div className="card">
              <h3 style={{ marginTop: 0 }}>Frame paths across generations</h3>
              <ul className="plain small generation-paths">
                {gen.map(({ d, f }) => (
                  <li key={f.id}>
                    <button onClick={() => inspect(d.delivery.id, f.outputSpans[0]!.start)}><strong>{d.delivery.label}</strong> · output {f.outputSpans.map(inclusiveLabel).join(', ')} ← source {f.sourceFrames.map(inclusiveLabel).join(', ')} <ArrowRight /></button>
                    <div className="muted">{pathSummary(f.path)}</div>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </>
      )}
      {a.lineageIssues.length > 0 && (
        <div className="banner warn small">
          <ul style={{ margin: 0 }}>{a.lineageIssues.map((i, k) => <li key={k}>{i.code}: {i.message}</li>)}</ul>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ Evidence */
export function EvidencePanel({ s, a, plan, integrations, opts }: { opts: PlanOptions; s: S; a: CampaignAnalysis; plan: RepairPlan; integrations: Record<string, Integration> }) {
  const [audit, setAudit] = useState<{ seq: number; at: string; actor: string; action: string; subject: string; hash: string }[] | null>(null);
  const c = s.working!;
  const [exportDigest, setExportDigest] = useState('');
  useEffect(() => { setAudit(null); setExportDigest(''); }, [a.campaignDigest, s.saved?.revision]);
  const [auditError, setAuditError] = useState('');
  const ev = useMemo(() => buildEvidence(c, a, plan, { generatedAt: new Date().toISOString(), integrations, simulation: s.dirty, savedRevision: s.saved?.revision }), [c, a, plan, integrations, s.dirty, s.saved?.revision]);
  async function exportReport(format: 'json' | 'md') {
    setAuditError('');
    let report = ev;
    if (backend.kind === 'forge') {
      const result = await backend.call<typeof ev>('evidence', {
        ...s.target, planOptions: opts, ...(s.dirty ? { simulation: c } : {}),
      });
      if (!result.ok) { setAuditError(failureMessage(result)); return; }
      report = result.data;
      if (report.json.campaign.digest !== a.campaignDigest) { setAuditError('Campaign changed. Refresh the report.'); return; }
    }
    setExportDigest(report.json.reportDigest);
    if (format === 'json') download(`cutrecall-evidence-${c.id}.json`, JSON.stringify(report.json, null, 2));
    else download(`cutrecall-evidence-${c.id}.md`, report.markdown, 'text/markdown');
  }
  return (
    <div className="panel" data-testid="evidence-panel">
      <div className="card report">
        <div className="row"><h2 className="grow">Release evidence</h2><span className="small muted">{s.dirty ? 'Unsaved simulation' : 'Saved revision ' + s.saved?.revision} · {ev.json.generatedAt.slice(0, 16).replace('T', ' ')} UTC</span></div>
        {!ev.json.complete && <details className="banner warn small"><summary>Incomplete report · {ev.json.incompleteBecause.length} open checks</summary>
          <ul>{ev.json.incompleteBecause.map((reason, index) => <li key={index}>{reason}</li>)}</ul>
        </details>}
        {a.deliveries.map(d => <div className="report-row" key={d.delivery.id}>
          <div><b>{d.delivery.label}</b><small className="tc">{d.editKey}</small></div>
          <div><StatusLabel d={d} /><small>{d.headline}</small></div>
          <div>{d.verification.label}<small>{d.delivery.render?.fileName ?? 'No attached file'}</small></div>
          <div>{d.published ? 'Already published' : d.approvals.missing.length ? 'Approval needed' : d.approvals.valid.length ? 'Approved' : 'No approval required'}<small>{d.approvals.valid.map(x => x.reviewer.name).join(', ') || d.nextOwner?.name}</small></div>
        </div>)}
        <p className="small muted">{ev.json.disclaimer}</p>
      </div>
      <div className="row">
        <button className="btn primary" onClick={() => void exportReport('json')} data-testid="download-evidence">Download evidence JSON</button>
        <button className="btn" onClick={() => void exportReport('md')}>Download readable report</button>
        <button className="btn subtle" disabled={backend.kind === 'local'} onClick={async () => { const r = await backend.call<typeof audit>('auditTrail', s.target); setAuditError(r.ok ? '' : failureMessage(r)); if (r.ok) setAudit(r.data); }}>Load audit trail</button>
        <span className="small muted">{exportDigest ? 'Last download' : 'Preview'} digest <span className="tc">{(exportDigest || ev.json.reportDigest).slice(0, 16)}</span></span>
      </div>
      <Err msg={auditError} />
      <details className="report-source"><summary>View the Markdown report</summary><pre className="small card" style={{ whiteSpace: 'pre-wrap', maxHeight: 360, overflow: 'auto', marginTop: 8 }}>{ev.markdown}</pre></details>
      {audit && (
        <table className="small">
          <thead><tr><th>#</th><th>Time</th><th>Actor</th><th>Action</th><th>Hash</th></tr></thead>
          <tbody>{audit.map((e) => <tr key={e.seq}><td>{e.seq}</td><td>{e.at}</td><td>{e.actor}</td><td>{e.action}: {e.subject}</td><td className="tc">{e.hash.slice(0, 12)}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}

export { when };
