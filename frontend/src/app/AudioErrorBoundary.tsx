// Catches render errors in the audio controls (the transport bar). The Project lives in the store,
// outside this boundary, so it is never changed here and editing keeps working (Req 15.5).
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}
interface State {
  failed: boolean;
  attempt: number;
}

export const AUDIO_ERROR_MESSAGE = 'Sound hit a problem. Your song is safe, and you can keep editing.';

export class AudioErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false, attempt: 0 };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Audio controls error', error, info.componentStack);
  }

  private retry = () => this.setState((s) => ({ failed: false, attempt: s.attempt + 1 }));

  override render() {
    if (this.state.failed) {
      return (
        <div role="alert" className="audio-error">
          <span>{AUDIO_ERROR_MESSAGE}</span>
          <button type="button" onClick={this.retry}>
            Try sound again
          </button>
        </div>
      );
    }
    return <div key={this.state.attempt}>{this.props.children}</div>;
  }
}
