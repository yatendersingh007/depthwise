"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { describeError, isSourceOff, type Envelope } from "./api";
import { nextDelay } from "./format";

export interface EnvelopeState<T> {
  data: Envelope<T> | null;
  /** Error of the last attempt (data from an earlier success is kept). */
  error: string | null;
  /** The server says this source is switched off or has no key: hide the panel. */
  off: boolean;
  loading: boolean;
  retry: () => void;
}

const isAbort = (err: unknown) => err instanceof DOMException && err.name === "AbortError";

/**
 * Loads a data envelope now and every `everyMs` while the tab is visible, keeping the last good
 * answer through failures and backing off (doubling, up to 8×) while the source keeps failing.
 * Reloads from scratch when `key` changes; `key` null = idle.
 */
export function useEnvelope<T>(key: string | null, fetcher: (signal: AbortSignal) => Promise<Envelope<T>>, everyMs: number): EnvelopeState<T> {
  const [state, setState] = useState<{ key: string | null; data: Envelope<T> | null; error: string | null; off: boolean }>({ key, data: null, error: null, off: false });
  const [nonce, setNonce] = useState(0);
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;

  useEffect(() => {
    if (!key) return;
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    let failures = 0;
    const run = async () => {
      ctrl = new AbortController();
      try {
        const data = await fetchRef.current(ctrl.signal);
        failures = data.stale ? failures + 1 : 0;
        if (!stopped) setState({ key, data, error: null, off: false });
      } catch (err) {
        if (stopped || isAbort(err)) return;
        if (isSourceOff(err)) {
          setState({ key, data: null, error: null, off: true });
          return; // off until the panel remounts
        }
        failures++;
        setState((s) => ({ key, data: s.key === key ? s.data : null, error: describeError(err), off: false }));
      }
      if (!stopped) timer = setTimeout(tick, nextDelay(everyMs, failures));
    };
    const tick = () => {
      if (typeof document === "undefined" || document.visibilityState === "visible") void run();
      else timer = setTimeout(tick, everyMs);
    };
    void run();
    return () => {
      stopped = true;
      ctrl?.abort();
      if (timer) clearTimeout(timer);
    };
  }, [key, everyMs, nonce]);

  const retry = useCallback(() => setNonce((n) => n + 1), []);
  const current = state.key === key;
  return {
    data: current ? state.data : null,
    error: current ? state.error : null,
    off: current && state.off,
    loading: key != null && (!current || (state.data == null && state.error == null && !state.off)),
    retry,
  };
}
