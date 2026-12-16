import { Component, type ErrorInfo, type ReactNode } from "react";
import { isStaleBuildError, reloadForNewBuild } from "../lib/lazy";
import { clearShift } from "../lib/storage";

interface Props {
  children: ReactNode;
}

interface State {
  error: unknown;
  stale: boolean;
}

/**
 * The last line of defence: if a screen throws while drawing, the player gets
 * a way back in instead of a blank page.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, stale: false };

  static getDerivedStateFromError(error: unknown): State {
    return { error, stale: isStaleBuildError(error) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // A new version replaced the files this tab was built from: reload once, quietly.
    if (isStaleBuildError(error) && reloadForNewBuild(error)) return;
    console.error("Hotel Alibi stopped drawing:", error, info.componentStack);
  }

  render() {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="boot boot--fault" role="alert">
        <p className="boot__line">
          {this.state.stale ? "The house has been redecorated." : "Something broke backstage."}
        </p>
        <p className="boot__sub">
          {this.state.stale
            ? "A new version of the game went live while this page was open. Reload to pick it up."
            : "The page hit an error it could not recover from. Reloading usually fixes it. Your cleared acts are kept."}
        </p>
        <div className="boot__row">
          <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
            Reload
          </button>
          {!this.state.stale && (
            <button
              type="button"
              className="btn btn--ghost"
              onClick={() => {
                // A saved call that cannot be drawn would break the page again on reload.
                clearShift();
                window.location.reload();
              }}
            >
              Reload without the saved call
            </button>
          )}
        </div>
      </div>
    );
  }
}
