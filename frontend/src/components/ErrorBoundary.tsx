"use client";

import { Component, type ErrorInfo, type ReactNode } from "react";

/**
 * True when `error` is a failed dynamic import (a code chunk that no longer exists, typically after a
 * redeploy while this tab was open). Re-rendering cannot fix it: the failed import stays cached, so the
 * page itself has to be reloaded.
 */
export function isChunkLoadError(error: unknown): boolean {
  const e = error as { name?: unknown; message?: unknown } | null | undefined;
  const text = `${typeof e?.name === "string" ? e.name : ""} ${typeof e?.message === "string" ? e.message : ""}`;
  return /ChunkLoadError|Loading (CSS )?chunk [\w-]+ failed|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i.test(text);
}

/** True when two reset-key lists differ in length or in any entry (compared with Object.is). */
export function resetKeysChanged(prev: readonly unknown[] | undefined, next: readonly unknown[] | undefined): boolean {
  const a = prev ?? [];
  const b = next ?? [];
  return a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));
}

interface Props {
  children?: ReactNode;
  /** While the boundary shows its fallback, a change in any entry (shallow compare) clears the error and renders the children again. */
  resetKeys?: readonly unknown[];
  /** Names the failed part in the console log. */
  label?: string;
  /** Replaces the default message. A function receives `reload`, which runs the same recovery as the default button. */
  fallback?: ReactNode | ((reload: () => void) => ReactNode);
}

interface State {
  error: { value: unknown } | null;
}

/**
 * Keeps a crash in one panel, chart cell, top-bar action or overlay from taking the whole workspace down.
 * The fallback offers "Reload panel": it re-renders the children, or reloads the page when the failure
 * was a code chunk that could not be fetched. `resetKeys` re-renders the children by itself once the thing
 * they show (a chart's symbol and interval, say) changes.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: { value: error } };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error(`[error boundary] ${this.props.label ?? "panel"} crashed`, error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && resetKeysChanged(prev.resetKeys, this.props.resetKeys)) this.setState({ error: null });
  }

  reload = () => {
    if (this.state.error && isChunkLoadError(this.state.error.value)) window.location.reload();
    else this.setState({ error: null });
  };

  render() {
    if (!this.state.error) return this.props.children;
    const { fallback } = this.props;
    if (typeof fallback === "function") return fallback(this.reload);
    if (fallback !== undefined) return fallback;
    return (
      <div className="empty-state" role="alert">
        <p>This panel hit an error.</p>
        <button type="button" className="btn small" onClick={this.reload}>
          Reload panel
        </button>
      </div>
    );
  }
}
