import { useEffect, useMemo, type ReactNode } from 'react';
import {
  describeInstant,
  inclusiveLabel,
  parseInstant,
  resolveFrame,
  timecode,
  type CampaignAnalysis,
  type DeliveryAnalysis,
  type SampleBundle,
  type StatusCode,
  type Span,
  union,
} from '@cutrecall/engine';
import { assetSprite, renderSprite, type Sprite } from './state.ts';

export const tone = (s: StatusCode): 'hold' | 'review' | 'ok' | 'wait' =>
  s === 'hold' || s === 'takedown-required' ? 'hold' : s === 'review-required' ? 'review' : s === 'replacement-awaiting-verification' || s === 'awaiting-approval' ? 'wait' : 'ok';
const ICON = { hold: '■', review: '?', ok: '✓', wait: '…' } as const;

export function StatusLabel({ d }: { d: DeliveryAnalysis }) {
  const t = tone(d.status);
  return (
    <span className={`status ${t}`}>
      <span className="ico" aria-hidden>{ICON[t]}</span>
      {d.label}
    </span>
  );
}

export function when(iso: string, zone: string) {
  const d = describeInstant(parseInstant(iso), zone);
  return { local: d.local.slice(11), date: d.local.slice(0, 10), utc: d.utc.slice(11, 16) + ' UTC' };
}

export function DecisionBoard({ a, selected, onSelect, preview, extra }: { a: CampaignAnalysis; selected?: string; onSelect: (id: string) => void; preview?: boolean; extra?: (d: DeliveryAnalysis) => ReactNode }) {
  const rows = [...a.deliveries].sort((x, y) => parseInstant(x.delivery.publishAt) - parseInstant(y.delivery.publishAt));
  const ship = rows.filter((d) => tone(d.status) === 'ok').length;
  return (
    <section aria-labelledby="board-h">
      <div className="row" style={{ marginBottom: 8 }}>
        <h2 id="board-h" style={{ margin: 0 }}>What can still go out on time?</h2>
        {preview && <span className="badge preview">Repair preview · not applied</span>}
        <span className="muted" data-testid="ship-count">
          {ship} of {rows.length} ready under checked rules · {a.counts.hold} hold · {a.counts['review-required']} review · {a.counts['replacement-awaiting-verification'] + a.counts['awaiting-approval']} waiting on evidence
          {a.counts['takedown-required'] ? ` · ${a.counts['takedown-required']} live, takedown required` : ''}
          {a.counts.published ? ` · ${a.counts.published} published` : ''}
        </span>
      </div>
      <div className="board" role="list">
        {rows.map((d) => {
          const w = when(d.delivery.publishAt, d.delivery.zone);
          return (
            <button key={d.delivery.id} role="listitem" className={`dcard ${tone(d.status)}`} aria-pressed={selected === d.delivery.id} onClick={() => onSelect(d.delivery.id)} data-testid={`card-${d.delivery.id}`} data-status={d.status}>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <strong>{d.delivery.label}</strong>
                <span className="tc small" title={`${w.date} ${w.local} · ${w.utc}`}>{w.local.slice(0, 5)} · {w.utc}</span>
              </div>
              <StatusLabel d={d} />
              <span className="small">{d.headline}</span>
              {extra?.(d)}
              <span className="small muted">
                {d.editKey} · {d.delivery.outlet} · {d.delivery.region}
                {d.nextOwner ? ` · next: ${d.nextOwner.name}` : ''}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** Source frames each delivery actually shows from the restricted asset, traced frame by frame (capped). */
function sourceUses(a: CampaignAnalysis, rootKey: string, asset: string): { range: Span; label: string; depth: number }[] {
  const e = a.index.edit(rootKey);
  if (!e) return [];
  const frames: Span[] = [];
  const limit = Math.min(e.duration, 20_000);
  let depth = 0;
  for (let f = 0; f < limit; f++) {
    const t = resolveFrame(a.index, rootKey, f);
    if (t.kind === 'asset' && t.asset === asset) {
      frames.push({ start: t.frame, end: t.frame + 1 });
      depth = Math.max(depth, t.path.length - 1);
    }
  }
  return union(frames).map((range) => ({ range, label: `${e.label} shows source ${inclusiveLabel(range)}`, depth }));
}

export function Timeline({ a, restrictionId, selected, onSelect, onFrame, zoom }: { a: CampaignAnalysis; restrictionId: string; selected?: string; onSelect: (id: string) => void; onFrame: (id: string, f: number) => void; zoom: 'restriction' | 'full' }) {
  const r = a.index.campaign.restrictions.find((x) => x.id === restrictionId);
  if (!r) return <div className="empty">No restriction defined.</div>;
  const asset = a.index.assets.get(`${r.asset.id}@${r.asset.revision}`);
  const total = asset?.available.end ?? Math.max(r.span.end + 50, 300);
  const view: Span = zoom === 'full' ? { start: 0, end: total } : { start: Math.max(0, r.span.start - 36), end: Math.min(total, r.span.end + 60) };
  const W = 1000, L = 150, rowH = 26;
  const sx = (f: number) => L + ((f - view.start) / (view.end - view.start)) * (W - L - 8);
  const rows = a.deliveries;
  const H = 60 + rows.length * rowH + 30 + rows.length * rowH + 20;
  const ticks: number[] = [];
  const step = view.end - view.start > 200 ? 24 : 12;
  for (let f = Math.ceil(view.start / step) * step; f <= view.end; f += step) ticks.push(f);
  const minW = (s: Span) => Math.max(2, sx(s.end) - sx(s.start));
  const outTop = 60 + rows.length * rowH + 30;
  const maxDur = Math.max(...rows.map((d) => a.index.edit(d.editKey)?.duration ?? 0), 1);
  const ox = (f: number) => L + (f / maxDur) * (W - L - 48);
  return (
    <section className="timeline card" aria-labelledby="tl-h">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 id="tl-h" style={{ margin: 0 }}>{asset?.label ?? r.asset.id} on one ruler</h2>
        <span className="small muted tc">restricted {inclusiveLabel(r.span)} (end {r.span.end} exclusive) · {r.span.end - r.span.start} frames</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Source frames ${view.start} to ${view.end} with restricted frames ${inclusiveLabel(r.span)} and each delivery's use`}>
        <defs>
          <pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="6" height="6" fill="var(--hold-subtle)" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--hold)" strokeWidth="2" />
          </pattern>
          <pattern id="unk" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
            <rect width="6" height="6" fill="var(--warn-subtle)" />
            <line x1="0" y1="0" x2="0" y2="6" stroke="var(--warn)" strokeWidth="2" />
          </pattern>
        </defs>
        <text x={4} y={14} fontSize={11} fill="var(--text-subtle)">SOURCE FRAMES</text>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={sx(t)} x2={sx(t)} y1={20} y2={H - 20} stroke="var(--border)" />
            <text x={sx(t)} y={14} fontSize={10} textAnchor="middle" className="tc" fill="var(--text-subtlest)">{t}</text>
          </g>
        ))}
        <rect x={sx(r.span.start)} y={22} width={minW(r.span)} height={20} fill="url(#hatch)" stroke="var(--hold)" />
        <text x={sx(r.span.start) + 4} y={36} fontSize={11} fontWeight={700} fill="var(--hold-text)">HOLD {inclusiveLabel(r.span)}</text>
        <line x1={sx(r.span.end)} x2={sx(r.span.end)} y1={20} y2={60 + rows.length * rowH} stroke="var(--hold)" strokeWidth={1.5} strokeDasharray="3 2" />
        <text x={sx(r.span.end) + 3} y={54} fontSize={10} fill="var(--hold-text)" className="tc">end {r.span.end}</text>
        {rows.map((d, i) => {
          const y = 60 + i * rowH;
          const uses = sourceUses(a, d.editKey, `${r.asset.id}@${r.asset.revision}`);
          return (
            <g key={d.delivery.id} onClick={() => onSelect(d.delivery.id)} style={{ cursor: 'pointer' }}>
              <rect x={0} y={y} width={W} height={rowH - 2} fill={selected === d.delivery.id ? 'var(--info-subtle)' : 'transparent'} />
              <text x={4} y={y + 16} fontSize={12} fill="var(--text)">{d.delivery.label}</text>
              {uses.map((u, j) => {
                const vis = { start: Math.max(view.start, u.range.start), end: Math.min(view.end, u.range.end) };
                if (vis.end <= vis.start) return null;
                return <rect key={j} x={sx(vis.start)} y={y + 4} width={minW(vis)} height={rowH - 10} rx={3} fill="var(--track)" stroke="var(--track-strong)"><title>{`${u.label}: source ${inclusiveLabel(u.range)}`}</title></rect>;
              })}
              {uses.length === 0 && <text x={L} y={y + 16} fontSize={11} fill="var(--text-subtlest)">does not use this source</text>}
            </g>
          );
        })}
        <text x={4} y={outTop - 8} fontSize={11} fill="var(--text-subtle)">OUTPUT FRAMES (each delivery, own timeline)</text>
        {rows.map((d, i) => {
          const y = outTop + i * rowH;
          const e = a.index.edit(d.editKey);
          const dur = e?.duration ?? 0;
          const review = d.reviews.map((x) => x.span);
          const uncertain = d.violations.filter((v) => v.certainty !== 'exact').flatMap((v) => v.outputSpans);
          return (
            <g key={d.delivery.id}>
              <text x={4} y={y + 16} fontSize={12} fill="var(--text)">{d.delivery.label}</text>
              <rect x={ox(0)} y={y + 6} width={Math.max(1, ox(dur) - ox(0))} height={rowH - 12} rx={2} fill="var(--neutral)" onClick={() => onSelect(d.delivery.id)} style={{ cursor: 'pointer' }} />
              {d.outsidePolicy.flatMap((f) => f.outputSpans).map((s, j) => <rect key={`o${j}`} x={ox(s.start)} y={y + 6} width={Math.max(2, ox(s.end) - ox(s.start))} height={rowH - 12} fill="none" stroke="var(--warn-text)" strokeDasharray="2 2"><title>{`uses restricted frames at ${inclusiveLabel(s)}, outside the active window`}</title></rect>)}
              {[...review, ...uncertain].map((s, j) => <rect key={`r${j}`} x={ox(s.start)} y={y + 6} width={Math.max(2, ox(s.end) - ox(s.start))} height={rowH - 12} fill="url(#unk)"><title>{`review required at ${inclusiveLabel(s)}`}</title></rect>)}
              {d.affectedSpans.map((s, j) => (
                <g key={`h${j}`} onClick={() => onFrame(d.delivery.id, s.start)} style={{ cursor: 'pointer' }} data-testid={`hold-${d.delivery.id}-${s.start}`}>
                  <rect x={ox(s.start)} y={y + 3} width={Math.max(3, ox(s.end) - ox(s.start))} height={rowH - 6} fill="var(--hold)" />
                  <text x={ox(s.end) + 4} y={y + 16} fontSize={10} className="tc" fill="var(--hold-text)">{inclusiveLabel(s)}</text>
                </g>
              ))}
              <text x={W - 4} y={y + 16} fontSize={10} fill="var(--text-subtlest)" className="tc" textAnchor="end">{dur}f</text>
            </g>
          );
        })}
      </svg>
      <div className="legend">
        <span><span className="sw" style={{ background: 'var(--track)', border: '1px solid var(--track-strong)' }} />source range used</span>
        <span><span className="sw" style={{ background: 'var(--hold)' }} />hold: restricted frames reach output</span>
        <span><span className="sw" style={{ border: '1px dashed var(--warn-text)' }} />restricted, outside active window</span>
        <span><span className="sw" style={{ background: 'repeating-linear-gradient(-45deg,var(--warn) 0 2px,var(--warn-subtle) 2px 5px)' }} />unresolved or uncertain</span>
      </div>
    </section>
  );
}

export function FrameView({ sprite, frame, label, sub, restricted, empty }: { sprite: Sprite | null; frame: number | null; label: string; sub: string; restricted?: boolean; empty?: string }) {
  const cols = 16;
  const ok = sprite && frame !== null && frame >= 0 && frame < sprite.frames;
  const rows = sprite ? Math.ceil(sprite.frames / cols) : 1;
  return (
    <figure style={{ margin: 0 }}>
      <div className={`frame ${restricted ? 'restricted' : ''}`}>
        {ok ? (
          <div
            className="img"
            role="img"
            aria-label={`${label} frame ${frame}`}
            style={{ backgroundImage: `url(${sprite!.url})`, backgroundSize: `${cols * 100}% ${rows * 100}%`, backgroundPosition: `${((frame! % cols) / (cols - 1)) * 100}% ${rows > 1 ? (Math.floor(frame! / cols) / (rows - 1)) * 100 : 0}%` }}
          />
        ) : (
          <div className="none">{empty ?? 'No preview available'}</div>
        )}
        <div className="cap"><span>{label}</span><span className="tc">{frame ?? '—'}</span></div>
      </div>
      <figcaption className="small muted" style={{ marginTop: 2 }}>{sub}{restricted ? ' · restricted frame' : ''}</figcaption>
    </figure>
  );
}

export function Inspector({ a, bundle, deliveryId, frame, setFrame, siteUrl }: { a: CampaignAnalysis; bundle: SampleBundle | null; deliveryId?: string; frame: number | null; setFrame: (f: number) => void; siteUrl?: string }) {
  const d = a.deliveries.find((x) => x.delivery.id === deliveryId) ?? a.deliveries[0];
  const e = d ? a.index.edit(d.editKey) : undefined;
  const f = frame ?? d?.affectedSpans[0]?.start ?? d?.outsidePolicy[0]?.outputSpans[0]?.start ?? 0;
  const trace = useMemo(() => (d && e ? resolveFrame(a.index, d.editKey, f) : null), [a, d, e, f]);
  useEffect(() => {
    const k = (ev: KeyboardEvent) => {
      if (!e || (ev.target as HTMLElement)?.tagName === 'INPUT' || (ev.target as HTMLElement)?.tagName === 'SELECT') return;
      if (ev.key === 'ArrowRight' || ev.key === '.') setFrame(Math.min(e.duration - 1, f + 1));
      if (ev.key === 'ArrowLeft' || ev.key === ',') setFrame(Math.max(0, f - 1));
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [e, f, setFrame]);
  if (!d || !e) return <aside className="card"><div className="empty">Select a delivery.</div></aside>;
  const restriction = a.index.campaign.restrictions[0];
  const srcFrame = trace?.kind === 'asset' ? trace.frame : null;
  const restricted = !!(trace?.kind === 'asset' && a.index.campaign.restrictions.some((r) => `${r.asset.id}@${r.asset.revision}` === trace.asset && srcFrame !== null && srcFrame >= r.span.start && srcFrame < r.span.end));
  const out = renderSprite(bundle, d.delivery.render?.artifactSha256);
  const src = trace?.kind === 'asset' ? assetSprite(bundle, trace.asset) : null;
  const w = when(d.delivery.publishAt, d.delivery.zone);
  const lift = restriction?.before ? when(restriction.before, d.delivery.zone) : null;
  const renderMatchesTimeline = d.verification.ok;
  const first = d.violations[0];
  return (
    <aside className="card" aria-labelledby="insp-h" data-testid="inspector">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 id="insp-h" style={{ margin: 0 }}>{d.delivery.label}</h2>
        <StatusLabel d={d} />
      </div>
      <p className="small" style={{ margin: '4px 0 8px' }} data-testid="inspector-headline">{d.headline}</p>
      <div className="frames">
        <FrameView sprite={src} frame={srcFrame} label={trace?.kind === 'asset' ? trace.asset.split('@')[0]! : trace?.kind === 'gap' ? 'gap' : 'unknown'} sub={trace?.kind === 'asset' ? `source frame ${srcFrame} · ${timecode(srcFrame!, e.rate)}` : trace?.kind === 'gap' ? 'black leader / gap' : (trace as { reason?: string })?.reason ?? ''} restricted={restricted} empty={trace?.kind === 'gap' ? 'Gap: no source footage' : undefined} />
        <FrameView sprite={out} frame={f} label={out ? out.label : 'render'} sub={`output frame ${f} · ${timecode(f, e.rate)}${out && !renderMatchesTimeline ? ' · file is NOT this timeline' : ''}`} restricted={restricted && renderMatchesTimeline} empty={d.delivery.render ? 'No viewing proxy for this file' : 'No render attached for this revision'} />
      </div>
      <div className="row" style={{ marginTop: 6 }}>
        <button className="btn subtle" onClick={() => setFrame(Math.max(0, f - 1))} aria-label="Previous output frame">◀ frame</button>
        <input type="number" aria-label="Output frame" value={f} min={0} max={e.duration - 1} onChange={(ev) => setFrame(Math.max(0, Math.min(e.duration - 1, Number(ev.target.value) || 0)))} />
        <button className="btn subtle" onClick={() => setFrame(Math.min(e.duration - 1, f + 1))} aria-label="Next output frame">frame ▶</button>
        {d.affectedSpans[0] && <button className="btn subtle" onClick={() => setFrame(d.affectedSpans[0]!.start)}>First affected</button>}
        <span className="small muted"><span className="kbd">←</span> <span className="kbd">→</span> step</span>
      </div>
      <p className="small muted" style={{ margin: '4px 0' }}>Images are labeled JPEG viewing proxies. Verification uses decoded-frame hashes of the original files.</p>
      <h3>Path</h3>
      <div className="path" data-testid="path">
        {(first?.path ?? trace?.path ?? []).length ? (
          <>
            <span className="node cr">{trace?.kind === 'asset' ? `${trace.asset.split('@')[0]} [${srcFrame}]` : restriction ? `${restriction.asset.id} [${inclusiveLabel(restriction.span)}]` : 'source'}</span>
            {[...(first?.path ?? trace?.path ?? [])].reverse().map((s, i) => (
              <span key={i} className="row" style={{ gap: 4 }}>
                <span aria-hidden>→</span>
                <span className="node cr" title={`${s.mapping}; placed at output ${inclusiveLabel(s.parentSpan)}`}>
                  {s.viaArtifact ? `render ${s.viaArtifact.artifactId} → ` : ''}
                  {s.editKey} · {s.track} · {s.label}
                </span>
              </span>
            ))}
            <span aria-hidden>→</span>
            <span className="node">{d.delivery.label} · {w.local.slice(0, 5)} ({w.utc})</span>
            <span aria-hidden>→</span>
            {d.delivery.jira ? (
              <a className="node atl" href={siteUrl ? `${siteUrl}/browse/${d.delivery.jira.key}` : undefined} target="_top">Jira {d.delivery.jira.key}</a>
            ) : (
              <span className="node atl" style={{ borderStyle: 'dashed' }}>No Jira work linked</span>
            )}
          </>
        ) : (
          <span className="muted">No restricted path in this delivery.</span>
        )}
      </div>
      <p className="small muted" style={{ margin: '4px 0' }}>Dashed: editorial edges kept by CutRecall. Blue: Atlassian work items.</p>
      <h3>Why</h3>
      <ul className="small" style={{ paddingLeft: 18, margin: 0 }}>
        {d.reasons.map((x, i) => <li key={i}>{x}</li>)}
      </ul>
      <dl className="small" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '2px 8px', margin: '8px 0' }}>
        <dt className="muted">Publishes</dt><dd style={{ margin: 0 }} className="tc">{w.date} {w.local} · {w.utc}</dd>
        {lift && <><dt className="muted">Lift</dt><dd style={{ margin: 0 }} className="tc">{lift.local} · {lift.utc}</dd></>}
        <dt className="muted">Rule</dt><dd style={{ margin: 0 }}>{restriction ? `${restriction.label} r${restriction.revision} · ${restriction.authority}` : '—'}</dd>
        <dt className="muted">Render</dt><dd style={{ margin: 0 }}>{d.verification.label}</dd>
        <dt className="muted">Owner</dt><dd style={{ margin: 0 }}>{d.nextOwner?.name ?? 'unassigned'} · {d.nextAction}</dd>
      </dl>
      <details>
        <summary>What was checked ({d.checked.length})</summary>
        <ul className="small" style={{ paddingLeft: 18 }}>{d.checked.map((x, i) => <li key={i}>{x}</li>)}</ul>
      </details>
    </aside>
  );
}
