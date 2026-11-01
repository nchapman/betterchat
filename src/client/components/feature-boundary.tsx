import { Component, type ReactNode } from 'react';

export class FeatureBoundary extends Component<
  { children: ReactNode; recoveryControls?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <div role="alert" className="error-message">
          Chat could not load. The connection settings are still available.{' '}
          <a href="./">Reload app</a> to try again.
          {this.props.recoveryControls}
        </div>
      );
    return this.props.children;
  }
}
