import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, CircleHelp, Cloud, FileUp, Film, Layers3, LoaderCircle, Monitor, Moon, Sun, X } from 'lucide-react';
import { backend } from './backend.ts';
import { SAMPLES, type SessionApi } from './state.ts';

export function Brand({ home }: { home?: () => void }) {
  const mark = <><img src="./icon.svg" alt="" width="32" height="32" />CutRecall</>;
  return home ? <button className="brand" onClick={home} aria-label="Back to project library">{mark}</button> : <div className="brand">{mark}</div>;
}

export function Modal({ title, close, children, className, testId }: { title: string; close: () => void; children: ReactNode; className?: string; testId?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const el = ref.current!;
    // The browser traps focus while the dialog is modal. Put focus back where it was when the dialog goes away.
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    el.showModal();
    return () => {
      el.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);
  // Escape asks the owner to close. The owner may refuse, for example while a save is running.
  return <dialog ref={ref} aria-labelledby={titleId} className={className} data-testid={testId} onCancel={(e) => { e.preventDefault(); close(); }}>
    <div className="row"><h2 id={titleId} className="grow">{title}</h2><button className="icon-btn" aria-label="Close" onClick={close}><X /></button></div>
    {children}
  </dialog>;
}

export function Utilities() {
  const [help, setHelp] = useState(false);
  const [light, setLight] = useState(() => (document.documentElement.dataset.studio ?? document.documentElement.dataset.colorMode) === 'light');
  return <>
    <span className="environment" data-testid="environment">{backend.kind === 'local' ? <><Monitor />Local preview · Disconnected</> : <><Cloud />Jira workspace</>}</span>
    <button className="icon-btn" aria-label={light ? 'Use dark theme' : 'Use light theme'} onClick={() => {
      const theme = light ? 'dark' : 'light';
      document.documentElement.dataset.studio = theme;
      try { localStorage.setItem('cutrecall.theme', theme); } catch { /* session only */ }
      setLight(!light);
    }}>{light ? <Moon /> : <Sun />}</button>
    <button className="icon-btn" aria-label="How to use CutRecall" onClick={() => setHelp(true)}><CircleHelp /></button>
    {help && <Modal title="How to use CutRecall" close={() => setHelp(false)}>
      <p>CutRecall checks which deliveries show restricted footage at their scheduled release time.</p>
      <ol className="instructions">
        <li>Open the race-car project. Extend the embargo with <b>+1 frame</b> to see which delivery changes.</li>
        <li>Compare the source and output in the inspector. Step through frames with <kbd>←</kbd> and <kbd>→</kbd>.</li>
        <li>Preview a repair. Then use <b>Verify &amp; approve</b> to check the replacement file against its timeline.</li>
        <li>Open <b>Evidence</b> to download a report with the findings and any remaining gaps.</li>
      </ol>
      <p className="muted small">Holds are advisory. CutRecall never publishes media. {backend.kind === 'local' ? 'Projects stay in this browser. Atlassian services are disconnected.' : 'Saved projects are shared on this Jira site.'}</p>
    </Modal>}
  </>;
}

export function Library({ s, open }: { s: SessionApi; open: (file: string, importFile?: boolean) => void }) {
  const [choose, setChoose] = useState(false);
  return <div className="library">
    <header className="mast"><div className="lib-width row"><Brand /><span className="grow" /><Utilities /></div></header>
    <main className="lib-width">
      <div className="library-intro">
        <div className="eyebrow"><span className="signal" />Release workbench</div>
        <h1>Choose a project</h1>
        <p>Trace restricted footage across edits, plan repairs and verify the final export.</p>
      </div>
      {s.error && <div className="banner hold" role="alert">{s.error}<button className="btn" onClick={() => location.reload()}>Reload</button></div>}
      <div className="projects">
        {SAMPLES.map((x, i) => {
          const resume = s.working?.id === x.id;
          return <button className="project" key={x.id} disabled={s.loading} onClick={() => open(x.file)} data-testid={`load-${x.file}`}>
            <span className="cover"><img src={`./${x.file}.webp`} alt="" /><span className="slate"><Film />{i ? 'Documentary' : 'Motorsport'}</span></span>
            <span className="project-body">
              <span className="project-meta"><Layers3 />{i ? '7 deliveries' : '4 deliveries'} <i /> {i ? '23.976' : '24'} fps <i /> Sample data</span>
              <strong>{x.title}</strong>
              <span className="project-desc">{i ? 'A bystander withdrew consent. Follow the footage through three generations of exports.' : 'A sponsor embargo ends at 18:00 IST. See how one extra frame changes the launch.'}</span>
              <span className={`btn big ${i ? 'subtle' : 'primary'}`}>{s.loading ? <><LoaderCircle className="spin" />Opening…</> : <>{resume ? 'Resume project' : i ? 'Load independent project' : 'Load sample launch'}<ArrowRight /></>}</span>
            </span>
          </button>;
        })}
      </div>
      <button className="import-row" onClick={() => setChoose(true)} disabled={s.loading}>
        <FileUp /><span><b>Import an OpenTimelineIO file</b><small>Check your own cut against a sample project’s restrictions.</small></span><ArrowRight />
      </button>
      <footer>Sample projects use numbered calibration footage. Opening a project creates no Jira work items.</footer>
    </main>
    {choose && <Modal title="Choose a restriction to check" close={() => setChoose(false)}>
      <p>Your timeline will open in Judge challenge. You can review media identities before adding the cut.</p>
      {SAMPLES.map((x, i) => <button className="import-row" key={x.id} onClick={() => { setChoose(false); open(x.file, true); }}><Film /><span>{i ? 'Harbour Lights · Consent withdrawn' : 'Race-car reveal · Sponsor embargo'}</span><ArrowRight /></button>)}
    </Modal>}
  </div>;
}
