import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** Names the part of the workbench that failed, for example "the issue panel". */
  label?: string;
  /** Runs before the boundary tries to render its children again. */
  onReset?: () => void;
  /** When any of these change, a failed boundary tries to render again. */
  resetKeys?: readonly unknown[];
}

/** Keeps a rendering failure from blanking the whole page. Saved revisions are never touched here. */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: unknown): { error: Error } {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('CutRecall rendering failed', error, info.componentStack);
  }

  override componentDidUpdate(previous: Props) {
    const { resetKeys } = this.props;
    if (this.state.error && resetKeys && (!previous.resetKeys || resetKeys.length !== previous.resetKeys.length || resetKeys.some((k, i) => !Object.is(k, previous.resetKeys![i])))) {
      this.setState({ error: null });
    }
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <div className="banner hold" role="alert">
      <div className="grow">
        <strong>Something went wrong{this.props.label ? ` in ${this.props.label}` : ''}.</strong>
        <div className="small">{error.message || 'Unexpected error.'}</div>
        <div className="small">Saved revisions are unchanged. Reloading returns to the last saved revision.</div>
      </div>
      <button className="btn" onClick={() => { this.props.onReset?.(); this.setState({ error: null }); }}>Try again</button>
      <button className="btn subtle" onClick={() => location.reload()}>Reload</button>
    </div>;
  }
}
