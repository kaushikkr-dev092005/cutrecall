import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Download, MessageSquare, ScanLine } from 'lucide-react';
import type { Handoff } from '@cutrecall/engine';
import type { GraphRun } from '../../../backend/service.ts';
import { download } from './backend.ts';
import { issueUrl } from './views.tsx';

function AskRovo({ reference }: { reference: string }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  // When chat cannot open, the question is shown open so it can be copied into Rovo by hand.
  const [manual, setManual] = useState(false);
  const prompt = `Recheck CutRecall handoff ${reference} with Check handoff. First, what changed since my last read, including any Jira status? Then, as it stands now: which completed work still has a problem? Cite source and output frames, the old plan's misses, effort and the next owner.`;
  const open = async () => {
    setBusy(true);
    setManual(false);
    try {
      const { rovo } = await import('@forge/bridge');
      if (!(await rovo.isEnabled())) {
        setMessage('Rovo is disabled on this site. The workbench comparison is still available. You can copy the question below if Rovo is available elsewhere.');
        setManual(true);
        return;
      }
      await rovo.open({ type: 'forge', agentKey: 'cutrecall-coordinator', agentName: 'CutRecall coordinator', prompt });
      setMessage('Check the answer in Rovo. Opening chat alone does not verify a response.');
    } catch {
      setMessage('Could not open chat. Select CutRecall coordinator in Rovo and use the question below.');
      setManual(true);
    } finally { setBusy(false); }
  };
  return <>
    <button className="btn primary" data-testid="ask-rovo" onClick={open} disabled={busy}><MessageSquare />{busy ? 'Opening…' : 'Ask Rovo to recheck'}</button>
    {message && <div className="small" role="status">{message}</div>}
    <details className="small muted" open={manual || undefined} key={manual ? 'manual' : 'closed'}><summary>Question for Rovo</summary>
      <p data-testid="rovo-question" style={{ userSelect: 'all' }}>{prompt}</p>
      <button className="btn subtle" data-testid="copy-rovo-question" onClick={async () => {
        try {
          await navigator.clipboard.writeText(prompt);
          setMessage('Question copied. Paste it into Rovo and review the answer there.');
        } catch {
          setMessage('Select the question and copy it by hand.');
        }
      }}>Copy question</button>
    </details>
  </>;
}

type Props = {
  comparison: Handoff;
  graph?: GraphRun;
  apply?: () => void;
  inspect?: (id: string) => void;
  siteUrl?: string;
};

export function HandoffPanel({ comparison: h, graph, apply, inspect, siteUrl }: Props) {
  const section = useRef<HTMLElement>(null);
  useEffect(() => { section.current?.scrollIntoView({ block: 'nearest' }); }, [graph?.reference, h.projectedDigest]);
  const conflicts = h.mapped.filter(x => x.doneButBlocked);
  const missing = h.oldPlanMisses;
  const held = conflicts.length === 1 && conflicts[0]?.status === 'hold' ? conflicts[0] : null;
  const heading = held && held.affectedFrames > 0 ?
    `Jira marks ${held.key} done. ${held.affectedFrames} ${held.affectedFrames === 1 ? 'frame is' : 'frames are'} still restricted.` :
    conflicts.length ? `${conflicts.length} completed ${conflicts.length === 1 ? 'item still needs' : 'items still need'} attention` :
    missing?.length ? 'The original repair leaves footage at risk' : !graph?.returnedKeys.length && graph ? 'No linked work visible' : 'Compare the repair plans';
  const metrics = [['Deliveries', 'deliveries'], ['On hold', 'holds'], ['Effort units', 'effort'], ['Exports', 'exports']] as const;
  const remaining = h.newPlanResidual?.length;
  return <section className="card handoff" ref={section} data-testid="handoff" aria-labelledby="handoff-title">
    <div className="row">
      <div className="grow">
        <div className="eyebrow">{graph ? `Teamwork Graph · ${graph.campaignIssue} · saved r${graph.revision}` : 'Manual simulation · No Atlassian data'}{h.sample && ' · Sample footage'}</div>
        <h2 id="handoff-title">{heading}</h2>
      </div>
      {graph && <span className="pill tc">Ref {graph.reference}</span>}
    </div>
    {graph?.truncated && <div className="banner warn" data-testid="graph-truncated">Partial graph. Visible work only. No missing links inferred. Recheck before applying.</div>}
    <div className="handoff-numbers" aria-label="Original campaign compared with linked deliveries">
      {metrics.map(([label, key]) => <div key={key}><small>{label}</small><div className="tc">
        {h.before[key] ?? '—'} <ArrowRight aria-label="to" /> <strong>{h.after[key] ?? '—'}</strong>
      </div></div>)}
    </div>
    <div className="grid2">
      <div className="handoff-proof">
        <h3>{graph ? 'Jira status and footage' : 'Linked footage'}</h3>
        {!h.mapped.length && <p className="small muted">No visible work matched a mapped delivery. This does not establish clearance.</p>}
        {h.mapped.map(d => <div key={d.key} className="handoff-item" data-testid="handoff-item">
          <div className="row"><b>{graph && issueUrl(siteUrl, d.key) ? <a href={issueUrl(siteUrl, d.key)} target="_top" rel="noopener">{d.key}</a> : d.key} · {d.label}</b>
            {graph && <span className="badge">{d.jiraStatus ?? 'Status unknown'}{d.category === 'done' && d.jiraStatus !== 'Done' ? ' · Done' : ''}</span>}
            <span className={d.doneButBlocked ? 'pill failed' : 'badge'}>{d.decision}</span>
          </div>
          {d.evidence.map((f, i) => <div className="small" key={i}>
            <div className="tc handoff-range">{f.source} · {f.frames.join(', ')} → output {f.output.join(', ')}</div>
            {f.rule} r{f.revision} · {f.why.join(' · ')} · {f.certainty}
          </div>)}
          <p className="small">{d.status === 'awaiting-approval' && d.approvalsMissing.length > 0 && <>Pending {d.approvalsMissing.join(', ')} approval. </>}{d.productionOwner && <b>{d.productionOwner} · </b>}{d.next}</p>
          <small>Scheduled <time dateTime={d.scheduled}>{d.scheduled}</time> · {d.edit} · {d.render}{graph && !d.category ? ' · Jira completion unknown' : ''}</small>
          {inspect && d.output.length > 0 && <div><button className="btn subtle" onClick={() => inspect(d.id)}><ScanLine />Inspect affected frames</button></div>}
        </div>)}
      </div>
      <div className="handoff-proof">
        <h3>Repair replay <span className="badge">Simulation</span></h3>
        <p className="small" data-testid="old-misses">{missing === null ? 'No feasible original plan to replay.' :
          missing.length ? <><b className="exposed">Original plan misses</b> {missing.map(x => x.label + ' · output ' + x.output.join(', ')).join(' / ')}</> :
          'No exposure found after replaying the original edits on visible work.'}</p>
        <div className="small"><b>Revised plan</b> · {h.after.solver} {remaining !== undefined && `· ${remaining} deliveries with remaining exposure`}</div>
        {h.repairs.map((x, i) => <div className="handoff-repair small" key={i}><span>{x.label}</span><span className="tc">{x.effort}</span></div>)}
        {!!h.newPlanReviews.length && <p className="small">{h.newPlanReviews.length} unresolved reviews</p>}
        <p className="small muted">{h.planBasis}</p>
      </div>
    </div>
    {graph && <>
      <div className="small muted" data-testid="graph-result">
        {graph.at} · {graph.query} · {graph.pages} {graph.pages === 1 ? 'page' : 'pages'} · {graph.returnedKeys.length} visible
        {graph.delta.triage.map(t => <div key={t.key}>{t.key} has no delivery mapping. Check whether it belongs in the release.</div>)}
        {graph.delta.removed.map(r => <div key={r.key}>{r.key} is no longer visible. Check access and reconcile the link. Any saved delivery stays in scope.</div>)}
      </div>
      <div className="row handoff-actions">
        <AskRovo key={graph.reference} reference={graph.reference} />
        {apply && <button className="btn" data-testid="apply-graph" disabled={graph.truncated} onClick={apply}>Preview on board</button>}
        <button className="btn subtle" onClick={() => download(`cutrecall-${graph.reference}.json`, JSON.stringify({
          schema: 'cutrecall.handoff-check/1', source: graph.source, reference: graph.reference, at: graph.at,
          root: graph.campaignIssue, revision: graph.revision, query: graph.query, visible: graph.returnedKeys,
          partial: graph.truncated, unmapped: graph.delta.triage.map(t => t.key), missingCount: graph.delta.removed.length,
          decisionDigest: graph.decisionDigest, comparison: h, rovo: 'Response not captured', release: 'Advisory preview only',
        }, null, 2))}><Download />Download comparison</button>
      </div>
      <small>{apply ? 'The board still shows the saved campaign. Preview before saving.' : 'Only an explicit save changes a campaign revision.'} The Rovo reference expires after 15 minutes or a newer check.</small>
    </>}
  </section>;
}
