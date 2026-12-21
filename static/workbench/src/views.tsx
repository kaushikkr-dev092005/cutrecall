import { CircleCheck, CirclePause, CircleHelp, Clock3, StepBack, StepForward, ScanLine, Crosshair } from 'lucide-react';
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
const ICON = { hold: CirclePause, review: CircleHelp, ok: CircleCheck, wait: Clock3 } as const;

export function StatusLabel({ d }: { d: DeliveryAnalysis }) {
  const t = tone(d.status);
  const Icon = ICON[t];
  return (
    <span className={`status ${t}`}>
      <Icon aria-hidden />
      {d.label}
    </span>
  );
}

/** A link to a Jira work item, or nothing. The site URL must be https and the key must look like an issue key. */
export function issueUrl(siteUrl: string | undefined, key: string): string | undefined {
  if (!siteUrl || !/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return undefined;
  try {
    const site = new URL(siteUrl);
    return site.protocol === 'https:' ? `${site.origin}/browse/${key}` : undefined;
  } catch {
    return undefined;
  }
}

export function when(iso: string, zone: string) {
  const d = describeInstant(parseInstant(iso), zone);
  return { local: d.local.slice(11), date: d.local.slice(0, 10), utc: d.utc.slice(11, 16) + ' UTC' };
}

export function DecisionBoard({ a, selected, onSelect, preview, extra }: { extra?: (d: DeliveryAnalysis) => ReactNode; a: CampaignAnalysis; selected?: string; onSelect: (id: string) => void; preview?: boolean }) {
  const rows = [...a.deliveries].sort((x, y) => parseInstant(x.delivery.publishAt) - parseInstant(y.delivery.publishAt));
  const ship = a.canShip.length;
  const waiting = a.counts['replacement-awaiting-verification'] + a.counts['awaiting-approval'];
  return (
    <section aria-labelledby="board-h">
      <div className="row board-head">
        <h2 id="board-h">Deliveries <span className="count">{rows.length}</span></h2>
        {preview && <span className="badge preview">Repair preview · not applied</span>}
        <div className="row" data-testid="ship-count" aria-live="polite">
          <span className="stat hold">{a.counts.hold} on hold</span>
          <span className="stat ok">{ship} ready</span>
          {a.counts['review-required'] > 0 && <span className="stat review">{a.counts['review-required']} to review</span>}
          {waiting > 0 && <span className="stat wait">{waiting} awaiting evidence</span>}
          {a.counts['takedown-required'] > 0 && <span className="stat hold">{a.counts['takedown-required']} live, takedown required</span>}
          {a.counts.published > 0 && <span className="stat ok">{a.counts.published} published</span>}
        </div>
      </div>
      <div className="board">
        {rows.map(d => {
          const w = when(d.delivery.publishAt, d.delivery.zone);
          return <button key={d.delivery.id} className={`dcard ${tone(d.status)}`} aria-pressed={selected === d.delivery.id} onClick={() => onSelect(d.delivery.id)} data-testid={`card-${d.delivery.id}`} data-status={d.status}>
            <span className="row"><strong>{d.delivery.label}</strong><span className="time" title={w.date + ' ' + w.local + ' · ' + w.utc}><Clock3 />{w.local.slice(0, 5)}</span></span>
            <StatusLabel d={d} />
            <span className="small muted">{tone(d.status) === 'ok' && !d.published ? d.outsidePolicy.length ? 'Outside the active window' : 'No restricted output frames' : d.headline}</span>
            {extra?.(d)}
          </button>;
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

function inspectedFrame(d: DeliveryAnalysis, frame: number | null) {
  return frame ?? d.affectedSpans[0]?.start ?? d.outsidePolicy[0]?.outputSpans[0]?.start ?? d.reviews[0]?.span.start ?? 0;
}

export function Timeline({ a, restrictionId, selected, onSelect, onFrame, zoom, frame }: { a: CampaignAnalysis; restrictionId: string; selected?: string; onSelect: (id: string) => void; onFrame: (id: string, f: number) => void; zoom: 'restriction' | 'full'; frame: number | null }) {
  const r = a.index.campaign.restrictions.find(x => x.id === restrictionId)!;
  const key = r.asset.id + '@' + r.asset.revision;
  const asset = a.index.assets.get(key);
  const total = asset?.available ?? { start: 0, end: Math.max(300, r.span.end + 50) };
  const view = zoom === 'full' ? total : { start: Math.max(total.start, r.span.start - 36), end: Math.min(total.end, r.span.end + 60) };
  const rows = useMemo(() => [...a.deliveries].sort((x, y) => parseInstant(x.delivery.publishAt) - parseInstant(y.delivery.publishAt))
    .map(d => ({ d, dur: a.index.edit(d.editKey)?.duration ?? 0, uses: sourceUses(a, d.editKey, key) })), [a, key]);
  const maximum = Math.max(1, ...rows.map(x => x.dur));
  const percent = (value: number) => value * 100 + '%';
  const sx = (n: number) => (n - view.start) / Math.max(1, view.end - view.start);
  const ox = (n: number) => n / maximum;
  const style = (span: Span, scale: typeof sx) => ({ left: percent(scale(span.start)), width: percent(scale(span.end) - scale(span.start)) });
  const tick = Math.max(1, Math.ceil((view.end - view.start) / 9 / 6)) * 6;
  const ticks: number[] = [];
  for (let f = Math.ceil(view.start / tick) * tick; f < view.end; f += tick) ticks.push(f);
  const active = rows.find(row => row.d.delivery.id === selected);
  const source = active && resolveFrame(a.index, active.d.editKey, inspectedFrame(active.d, frame));
  const marker = source?.kind === 'asset' && source.asset === key ? source.frame : null;
  return <section className="timeline" aria-label="Source and output frames">
    <div className="track-heading"><b>Source frames</b><span className="tc">{asset?.label.split(' · ')[0]} · <em>{inclusiveLabel(r.span)} restricted</em></span></div>
    <div className="track-row ruler"><span>Delivery</span><div className="scale">
      {ticks.map(t => <span key={t} style={{ left: percent(sx(t)) }}>{t}</span>)}
    </div><span>Source</span></div>
    {rows.map(({ d, dur, uses }) => {
      const current = d.delivery.id === selected;
      return <button className="track-row" key={d.delivery.id} aria-pressed={current} onClick={() => onSelect(d.delivery.id)}>
        <span>{d.delivery.label}</span>
        <span className="rail">
          <span className="zone" style={style(r.span, sx)} />
          {uses.map(({ range, label }, i) => <span className="bar used" key={i} title={label} style={style(range, sx)} />)}
          {d.violations.filter(f => f.restrictionId === r.id).flatMap(f => f.sourceFrames.map((span, i) =>
            <span className={'bar ' + (f.certainty === 'exact' ? 'blocked' : 'uncertain')} key={f.id + i} style={style(span, sx)} />))}
          {d.outsidePolicy.filter(f => f.restrictionId === r.id).flatMap(f => f.sourceFrames).map((span, i) => <span className="bar outside" key={i} style={style(span, sx)} />)}
          {current && marker !== null && <span className="playhead" style={{ left: percent(sx(marker + .5)) }} />}
        </span>
        <span title={uses.map(u => u.label).join(', ')}>{dur > 20000 ? 'Partial' : uses.length === 1 ? inclusiveLabel(uses[0]!.range) : uses.length ? uses.length + ' spans' : d.reviews.length ? 'Unknown' : 'No use'}</span>
      </button>;
    })}
    <div className="track-heading"><b>Output frames</b><span className="tc">0 – {maximum - 1}</span></div>
    {rows.map(({ d, dur }) => {
      const current = d.delivery.id === selected;
      const uncertain = [...d.reviews.map(x => x.span), ...d.violations.filter(v => v.certainty !== 'exact').flatMap(v => v.outputSpans)];
      return <button className="track-row output" key={d.delivery.id} aria-pressed={current} onClick={ev => {
        const rail = ev.currentTarget.querySelector('.rail')!.getBoundingClientRect();
        const n = Math.floor((ev.clientX - rail.left) * maximum / rail.width);
        if (ev.detail && n >= 0 && n < dur) onFrame(d.delivery.id, n);
        else onSelect(d.delivery.id);
      }}>
        <span>{d.delivery.label}</span>
        <span className="rail">
          <span className="bar duration" style={{ width: percent(ox(dur)) }} />
          {d.outsidePolicy.flatMap(x => x.outputSpans).map((span,i) => <span key={i} className="bar outside" style={style(span, ox)} />)}
          {uncertain.map((span,i) => <span key={i} className="bar uncertain" style={style(span, ox)} />)}
          {union(d.violations.filter(v => v.certainty === 'exact').flatMap(v => v.outputSpans)).map((span,i) => <span key={i} className="bar blocked" style={style(span, ox)} title={'Hold at output ' + inclusiveLabel(span)}
            data-testid={`hold-${d.delivery.id}-${span.start}`} onClick={ev => { ev.stopPropagation(); onFrame(d.delivery.id, span.start); }} />)}
          {current && <span className="playhead" style={{ left: percent(ox(inspectedFrame(d, frame) + .5)) }} />}
        </span>
        <span className={tone(d.status) === 'hold' ? 'exposed' : ''}>{d.affectedSpans.length ? d.affectedSpans.map(inclusiveLabel).join(', ') : dur + 'f'}</span>
      </button>;
    })}
    <div className="legend"><span><i className="used" />Source used</span><span><i className="blocked" />Hold</span><span><i className="outside" />Outside window</span><span><i className="uncertain" />Review</span></div>
  </section>;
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
  const f = d ? inspectedFrame(d, frame) : 0;
  const trace = useMemo(() => (d && e ? resolveFrame(a.index, d.editKey, f) : null), [a, d, e, f]);
  useEffect(() => {
    const k = (ev: KeyboardEvent) => {
      if (!e || ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || (ev.target as HTMLElement)?.closest('input, select, textarea, dialog, [role="tab"], [contenteditable]')) return;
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

  return (
    <aside className="card inspector" aria-labelledby="insp-h" data-testid="inspector">
      <div className="eyebrow"><ScanLine />Frame inspector</div>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 id="insp-h" style={{ margin: 0 }}>{d.delivery.label}</h2>
        <StatusLabel d={d} />
      </div>
      <p className="small" style={{ margin: '5px 0 16px' }} data-testid="inspector-headline">{d.headline}</p>
      <div className="frames">
        <FrameView sprite={src} frame={srcFrame} label={trace?.kind === 'asset' ? trace.asset.split('@')[0]! : trace?.kind === 'gap' ? 'gap' : 'unknown'} sub={trace?.kind === 'asset' ? `source frame ${srcFrame} · ${timecode(srcFrame!, e.rate)}` : trace?.kind === 'gap' ? 'black leader / gap' : (trace as { reason?: string })?.reason ?? ''} restricted={restricted} empty={trace?.kind === 'gap' ? 'Gap: no source footage' : undefined} />
        <FrameView sprite={out} frame={f} label={out ? out.label : 'render'} sub={`output frame ${f} · ${timecode(f, e.rate)}${out && !renderMatchesTimeline ? ' · file is NOT this timeline' : ''}`} restricted={restricted && renderMatchesTimeline} empty={d.delivery.render ? 'No viewing proxy for this file' : 'No render attached for this revision'} />
      </div>
      <input className="scrub" type="range" aria-label="Scrub output frames" min={0} max={Math.max(0, e.duration - 1)} value={f} onChange={ev => setFrame(+ev.target.value)} />
      <div className="row transport">
        <button className="icon-btn" disabled={!f} onClick={() => setFrame(f - 1)} aria-label="Previous output frame"><StepBack /></button>
        <input type="number" aria-label="Output frame" value={f} min={0} max={e.duration - 1} onChange={ev => setFrame(Math.max(0, Math.min(e.duration - 1, Math.trunc(Number(ev.target.value)) || 0)))} />
        <button className="icon-btn" disabled={f >= e.duration - 1} onClick={() => setFrame(f + 1)} aria-label="Next output frame"><StepForward /></button>
        <span className="grow" />
        {d.affectedSpans[0] && <button className="btn subtle" onClick={() => setFrame(d.affectedSpans[0]!.start)}><Crosshair />First affected</button>}
      </div>
      <p className="small muted">{a.index.campaign.synthetic ? 'Sample calibration footage · ' : ''}JPEG previews · Verification uses original file hashes.</p>
      <h3>Frame path</h3>
      <div className="path" data-testid="path">
        {(trace?.path ?? []).length ? (
          <>
            <span className="node cr">{trace?.kind === 'asset' ? `${trace.asset.split('@')[0]} [${srcFrame}]` : restriction ? `${restriction.asset.id} [${inclusiveLabel(restriction.span)}]` : 'source'}</span>
            {[...(trace?.path ?? [])].reverse().map((s, i) => (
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
              <a className="node atl" href={issueUrl(siteUrl, d.delivery.jira.key)} target="_top" rel="noopener">Jira {d.delivery.jira.key}{d.delivery.jira.source === 'manual' ? ' · manual link' : ''}</a>
            ) : (
              <span className="node atl" style={{ borderStyle: 'dashed' }}>No Jira work linked</span>
            )}
          </>
        ) : (
          <span className="muted">No restricted path in this delivery.</span>
        )}
      </div>
      <div className="next small"><strong>{d.nextOwner?.name ?? 'Next step'}</strong> · {d.nextAction}</div>
      <details className="why"><summary>Decision details</summary>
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
      </details>
      <details>
        <summary>What was checked ({d.checked.length})</summary>
        <ul className="small" style={{ paddingLeft: 18 }}>{d.checked.map((x, i) => <li key={i}>{x}</li>)}</ul>
      </details>
    </aside>
  );
}
