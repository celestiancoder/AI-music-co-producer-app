// Catches render errors inside the co-producer panel only (Req 17.7). The Project, playback and
// editing live outside this boundary and are not touched.
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}
interface State {
  failed: boolean;
  attempt: number;
}

export const PANEL_ERROR_MESSAGE = 'The co-producer hit a problem. Your song is safe.';

export class CoProducerErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Co-producer panel error', error, info.componentStack);
  }

  private reload = () => this.setState((s) => ({ failed: false, attempt: s.attempt + 1 }));

  override render() {
    if (this.state.failed) {
      return (
        <div role="alert" className="coproducer-error">
          <p>{PANEL_ERROR_MESSAGE}</p>
          <button type="button" onClick={this.reload}>
            Reload panel
          </button>
        </div>
      );
    }
    // The key remounts the panel after a reload, so its state starts fresh.
    return <div key={this.state.attempt}>{this.props.children}</div>;
  }
}
