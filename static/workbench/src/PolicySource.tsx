/**
 * Bind a restriction to a confirmed Confluence policy passage, and check bound pages for changes.
 * The page is read on the server as you; the rule (frames and times) is always typed or confirmed here
 * by a person. Contract-tested with fakes; not yet verified on a live Confluence site.
 */
import { useEffect, useId, useState } from 'react';
import { bindPolicyEvidence, confluenceBound, inclusiveLabel, POLICY_STATE_TEXT, type PolicySourceState } from '@cutrecall/engine';
import type { BindResult, PolicyCheckResult } from '../../../backend/policy.ts';
import { backend, bindPolicySource, checkPolicySources } from './backend.ts';
import type { SessionApi } from './state.ts';
import { when } from './views.tsx';

type Proposal = Extract<BindResult, { state: 'proposed' }>;

const STATE_LABEL: Record<PolicySourceState, { text: string; tone: 'verified' | 'failed' | 'unverified' }> = {
  current: { text: 'Current', tone: 'verified' },
  'version-changed': { text: 'New page version: review', tone: 'failed' },
  'passage-missing': { text: 'Passage changed: review', tone: 'failed' },
  'not-accessible': { text: 'Not accessible: review', tone: 'failed' },
  unverified: { text: 'Could not check', tone: 'unverified' },
  'not-checked': { text: 'Not checked', tone: 'unverified' },
};

const UNVERIFIED_NOTE = 'Confluence binding is contract-tested with simulated pages only. It has not been verified on a live Confluence site.';
const safeLink = (u?: string) => (u && /^https:\/\/[^\s"'<>]+$/.test(u) ? u : undefined);

export function PolicySource({ s }: { s: SessionApi }) {
  const c = s.working!;
  const id = useId();
  const local = backend.kind === 'local';
  const [restrictionId, setRestrictionId] = useState(c.restrictions[0]?.id ?? '');
  const [pageId, setPageId] = useState('');
  const [passage, setPassage] = useState('');
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [rule, setRule] = useState<{ first: string; last: string; before: string; notBefore: string } | null>(null);
  const [check, setCheck] = useState<PolicyCheckResult | null>(null);
  const [notice, setNotice] = useState<{ tone: 'hold' | 'warn'; text: string } | null>(null);
  const [busy, setBusy] = useState('');
  const bound = confluenceBound(c);
  const restriction = c.restrictions.find((r) => r.id === restrictionId);

  useEffect(() => {
    setProposal(null);
    setCheck(null);
  }, [c.id, s.saved?.revision]);

  const blocked = local || s.dirty || !s.saved || !!busy;

  const read = async () => {
    setNotice(null);
    setProposal(null);
    setBusy('bind');
    const r = await bindPolicySource(s.target, { restrictionId, pageId, passage });
    setBusy('');
    if (!r.ok) return setNotice({ tone: r.code === 'disconnected' ? 'warn' : 'hold', text: r.error });
    if (r.data.state !== 'proposed') return setNotice({ tone: 'warn', text: `${r.data.state === 'not-connected' ? 'Confluence not connected' : r.data.state === 'not-accessible' ? 'Not accessible' : 'Unavailable'}. ${r.data.message}` });
    const p = r.data;
    setProposal(p);
    setRule({ first: String(p.rule.span.start), last: String(p.rule.span.end - 1), before: p.rule.before ?? '', notBefore: p.rule.notBefore ?? '' });
  };

  const confirm = () => {
    if (!proposal || !rule) return;
    const first = Number(rule.first), last = Number(rule.last);
    const ok = s.apply(
      (x) => bindPolicyEvidence(x, proposal.restrictionId, proposal.evidence, {
        span: { start: first, end: last + 1 },
        before: rule.before.trim() || null,
        notBefore: rule.notBefore.trim() || null,
      }, `Producer via CutRecall (Confluence page ${proposal.page.id} v${proposal.page.version})`),
      `Bind ${proposal.restrictionId} to Confluence page ${proposal.page.id} v${proposal.page.version}`,
    );
    if (ok) {
      setProposal(null);
      setNotice({ tone: 'warn', text: 'Confirmed as a simulation. Save changes to make it the campaign rule.' });
    }
  };

  const runCheck = async () => {
    setNotice(null);
    setBusy('check');
    const r = await checkPolicySources(s.target);
    setBusy('');
    if (!r.ok) return setNotice({ tone: r.code === 'disconnected' ? 'warn' : 'hold', text: r.error });
    setCheck(r.data);
  };

  const fmt = (iso?: string) => (iso ? `${when(iso, c.zone).date} ${when(iso, c.zone).local}` : 'none');

  return (
    <div className="card" data-testid="policy-source" style={{ minWidth: 0 }}>
      <h2 style={{ marginTop: 0 }}>Policy source in Confluence</h2>
      <p className="small">Bind a restriction to the policy passage it comes from. CutRecall reads the page as you, saves the page ID, the version you reviewed and the passage, and later re-checks the page. A changed page never changes the rule by itself: you review the difference and confirm the rule again.</p>
      <p className="small muted" data-testid="policy-unverified">{UNVERIFIED_NOTE}</p>
      {local && <div className="banner warn small" role="status" data-testid="policy-disconnected"><strong>Confluence not connected.</strong> The local preview has no Atlassian connection. Install CutRecall in Jira with the Confluence page scope to use this.</div>}
      {!local && check?.connection === 'not-connected' && <div className="banner warn small" role="status" data-testid="policy-disconnected"><strong>Confluence not connected.</strong> This installation cannot read Confluence. Bound restrictions stay flagged for review until a check succeeds.</div>}
      {s.dirty && !local && <p className="small muted">Save first: pages are checked against the saved revision.</p>}

      <fieldset style={{ border: 0, padding: 0, margin: '8px 0 0', minWidth: 0 }}>
        <legend className="small"><strong>Bind a passage</strong></legend>
        <label className="small" htmlFor={`${id}-r`}>Restriction</label>
        <select id={`${id}-r`} value={restrictionId} onChange={(e) => { setRestrictionId(e.target.value); setProposal(null); }} style={{ width: '100%' }} data-testid="policy-restriction">
          {c.restrictions.map((r) => <option key={r.id} value={r.id}>{r.label} (r{r.revision}){r.evidence?.kind === 'confluence' ? ` · page ${r.evidence.ref} v${r.evidence.revision}` : ''}</option>)}
        </select>
        <label className="small" htmlFor={`${id}-p`}>Confluence page ID or link</label>
        <input id={`${id}-p`} type="text" inputMode="url" value={pageId} onChange={(e) => setPageId(e.target.value)} placeholder="123456 or https://…/wiki/spaces/…/pages/123456" style={{ width: '100%', boxSizing: 'border-box' }} data-testid="policy-page" />
        <label className="small" htmlFor={`${id}-t`}>Passage, copied from the page</label>
        <textarea id={`${id}-t`} rows={3} value={passage} onChange={(e) => setPassage(e.target.value)} style={{ width: '100%', boxSizing: 'border-box' }} data-testid="policy-passage" />
        <div className="row" style={{ marginTop: 6, flexWrap: 'wrap' }}>
          <button className="btn" disabled={blocked || !restriction || !pageId.trim() || !passage.trim()} onClick={read} data-testid="policy-read">{busy === 'bind' ? 'Reading page…' : 'Read page and propose'}</button>
        </div>
      </fieldset>

      {notice && <div className={`banner ${notice.tone} small`} role="status" data-testid="policy-notice">{notice.text}</div>}

      {proposal && rule && (
        <div className="card draft" data-testid="policy-confirm" style={{ marginTop: 8 }}>
          <strong className="small">Confirm what will be stored</strong>
          <dl className="small" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, max-content) minmax(0, 1fr)', gap: '4px 12px', margin: '8px 0', overflowWrap: 'anywhere' }}>
            <dt>Restriction</dt><dd style={{ margin: 0 }}>{restriction?.label ?? proposal.restrictionId}</dd>
            <dt>Page</dt><dd style={{ margin: 0 }}>{proposal.page.title} · ID {proposal.evidence.ref}</dd>
            <dt>Reviewed version</dt><dd style={{ margin: 0 }}>v{proposal.evidence.revision}{proposal.page.lastModified ? `, edited ${proposal.page.lastModified.slice(0, 16).replace('T', ' ')} UTC` : ''}</dd>
            <dt>Link</dt><dd style={{ margin: 0 }}>{safeLink(proposal.evidence.link) ? <a href={safeLink(proposal.evidence.link)} target="_blank" rel="noreferrer noopener">{proposal.evidence.link}</a> : 'none returned'}</dd>
            <dt>Passage</dt><dd style={{ margin: 0 }}><q>{proposal.evidence.excerpt}</q></dd>
          </dl>
          <p className="small muted">The rule below is the current rule, not a reading of the passage. Check it against the passage and change it if the passage says otherwise.</p>
          <div className="row small" style={{ flexWrap: 'wrap', gap: 8 }}>
            <label>First frame <input type="number" min={0} value={rule.first} onChange={(e) => setRule({ ...rule, first: e.target.value })} style={{ width: 90 }} data-testid="policy-first" /></label>
            <label>Last frame (inclusive) <input type="number" min={0} value={rule.last} onChange={(e) => setRule({ ...rule, last: e.target.value })} style={{ width: 90 }} /></label>
          </div>
          <label className="small" htmlFor={`${id}-b`}>Restricted before (ISO time with offset, empty for none)</label>
          <input id={`${id}-b`} type="text" value={rule.before} onChange={(e) => setRule({ ...rule, before: e.target.value })} style={{ width: '100%', boxSizing: 'border-box' }} data-testid="policy-before" />
          <label className="small" htmlFor={`${id}-n`}>Restricted from (ISO time with offset, empty for none)</label>
          <input id={`${id}-n`} type="text" value={rule.notBefore} onChange={(e) => setRule({ ...rule, notBefore: e.target.value })} style={{ width: '100%', boxSizing: 'border-box' }} />
          <div className="row end" style={{ marginTop: 8, flexWrap: 'wrap' }}>
            <button className="btn subtle" onClick={() => setProposal(null)}>Cancel</button>
            <button className="btn primary" onClick={confirm} data-testid="policy-confirm-button">Confirm passage and rule</button>
          </div>
        </div>
      )}

      <div style={{ marginTop: 12 }}>
        <strong className="small">Bound pages</strong>
        {bound.length === 0 ? (
          <p className="small muted" data-testid="policy-none">No restriction is bound to a Confluence page. Jira-only projects need nothing here.</p>
        ) : (
          <ul className="plain small" data-testid="policy-bound">
            {bound.map((r) => (
              <li key={r.id} style={{ overflowWrap: 'anywhere' }}>{r.label}: page {r.evidence!.ref}, reviewed v{r.evidence!.revision} · frames {inclusiveLabel(r.span)} · restricted before {fmt(r.before)}{safeLink(r.evidence!.link) ? <> · <a href={safeLink(r.evidence!.link)} target="_blank" rel="noreferrer noopener">open page</a></> : null}</li>
            ))}
          </ul>
        )}
        <div className="row" style={{ flexWrap: 'wrap' }}>
          <button className="btn" disabled={blocked || bound.length === 0} onClick={runCheck} data-testid="policy-check">{busy === 'check' ? 'Checking…' : 'Check policy pages now'}</button>
        </div>
      </div>

      {check && (
        <div data-testid="policy-results" style={{ marginTop: 8 }}>
          <p className="small muted">Checked {check.checkedAt.slice(0, 16).replace('T', ' ')} UTC as you, against saved revision {check.revision}.</p>
          <ul className="plain small">
            {check.rows.map((row) => (
              <li key={row.restrictionId} style={{ marginBottom: 8, overflowWrap: 'anywhere' }} data-testid={`policy-row-${row.restrictionId}`}>
                <span className={`pill ${STATE_LABEL[row.state].tone}`}>{STATE_LABEL[row.state].text}</span>{' '}
                <strong>{row.label}</strong>: page {row.pageId}, reviewed v{row.boundVersion ?? '?'}{row.currentVersion !== undefined ? `, now v${row.currentVersion}` : ''}. {POLICY_STATE_TEXT[row.state]}.
                {row.state === 'not-accessible' && <div className="muted">You cannot read this page now, so nothing from it is shown. Ask someone with access to review it, or ask the page owner for access.</div>}
                {row.diff && (
                  <div className="grid2" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))', marginTop: 4 }}>
                    <figure style={{ margin: 0 }}>
                      <figcaption className="muted">Reviewed version v{row.boundVersion}</figcaption>
                      <blockquote style={{ margin: 0, whiteSpace: 'pre-wrap' }} data-testid="policy-diff-before">{row.diff.before}</blockquote>
                    </figure>
                    <figure style={{ margin: 0 }}>
                      <figcaption className="muted">Current version v{row.currentVersion}{row.diff.passageFound ? '' : ' (passage not found word for word)'}</figcaption>
                      <blockquote style={{ margin: 0, whiteSpace: 'pre-wrap' }} data-testid="policy-diff-after">{row.diff.after || 'The matching part of the page could not be located. Open the page to review it.'}</blockquote>
                    </figure>
                  </div>
                )}
              </li>
            ))}
          </ul>
          {check.dependents.length > 0 ? (
            <div className="banner hold small" role="status" data-testid="policy-dependents">
              <div><strong>Policy source changed — review these deliveries before release:</strong>
                <ul>{check.dependents.map((d) => <li key={d.deliveryId}>{d.label}: {d.restrictions.map((r) => `${r.label} (${r.inWindow ? 'in its window' : 'outside its window now'})`).join(', ')}</li>)}</ul>
                Other deliveries do not use the affected frames and are unchanged. To clear the review, read the page again above and confirm the rule against the current version, then save.
              </div>
            </div>
          ) : check.rows.length > 0 && <p className="small">No delivery depends on a policy source that needs review.</p>}
        </div>
      )}
    </div>
  );
}
