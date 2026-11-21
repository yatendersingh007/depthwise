"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { describeError, isAbort } from "./api";

export interface Poll<T> {
  data: T | null;
  /** User-facing error of the last attempt (data from an earlier success is kept). */
  error: string | null;
  loading: boolean;
  retry: () => void;
}

/**
 * Loads `fetcher` now and every `everyMs` while the tab is visible; reloads
 * from scratch when `key` changes. `errorSymbol` names the market in errors.
 */
export function usePoll<T>(key: string | null, fetcher: (signal: AbortSignal) => Promise<T>, everyMs: number, errorSymbol?: string): Poll<T> {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: string | null }>({ key, data: null, error: null });
  const [nonce, setNonce] = useState(0);
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;

  useEffect(() => {
    if (!key) return;
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const run = async () => {
      ctrl = new AbortController();
      try {
        const data = await fetchRef.current(ctrl.signal);
        if (!stopped) setState({ key, data, error: null });
      } catch (err) {
        if (!stopped && !isAbort(err)) setState((s) => ({ key, data: s.key === key ? s.data : null, error: describeError(err, errorSymbol) }));
      }
      if (!stopped) timer = setTimeout(tick, everyMs);
    };
    const tick = () => {
      if (document.visibilityState === "visible") void run();
      else timer = setTimeout(tick, everyMs);
    };
    void run();
    return () => {
      stopped = true;
      ctrl?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [key, everyMs, nonce, errorSymbol]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  const current = state.key === key;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    loading: key != null && (!current || (state.data == null && state.error == null)),
    retry,
  };
}
