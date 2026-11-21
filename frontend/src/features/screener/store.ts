"use client";

import { useEffect, useSyncExternalStore } from "react";
import { ApiError, apiRequest } from "@/lib/api";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { loadJson, saveJson } from "@/lib/storage";
import { DEFAULT_STATE, EMPTY_HISTORY, parseState, recordDraft, redoDraft, sameDefinition, undoDraft, type Draft, type DraftHistory, type ScreenerState } from "./screens";
import type { ScreenerSnapshot } from "./types";

/**
 * Shared stores for the dock panel and the full view, so both show the same data and
 * scans and only one poller runs.
 */

function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      listeners.forEach((fn) => fn());
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

// --- Market data -------------------------------------------------------------------------

export interface DataState {
  /** "warming": the backend is still loading its first prices. */
  status: "loading" | "warming" | "ready" | "error";
  /** The last good snapshot; kept on screen through errors. */
  data: ScreenerSnapshot | null;
  error: string | null;
  refreshing: boolean;
  /** Failed fetches in a row (0 after a success). */
  failures: number;
  /** When the next automatic fetch is due (ms epoch), or null when none is scheduled. */
  nextAt: number | null;
}

/** Normal refresh interval. */
export const POLL_MS = 30_000;
/** Retries after errors double from POLL_MS up to this. */
export const MAX_RETRY_MS = 5 * 60_000;
/** While the server is still loading its first prices (503) and nothing is on screen yet. */
export const WARMING_RETRY_MS = 4000;

/** Delay before the next fetch after `failures` failed fetches in a row: 30 s, 60 s, 120 s, 240 s, then 5 min. */
export const retryDelay = (failures: number) => (failures <= 0 ? POLL_MS : Math.min(POLL_MS * 2 ** (failures - 1), MAX_RETRY_MS));

export interface PollerDeps {
  fetchSnapshot(signal: AbortSignal): Promise<ScreenerSnapshot>;
  /** The page is in a background tab: skip the fetch and check again later. */
  isHidden(): boolean;
  now(): number;
}

const INITIAL: DataState = { status: "loading", data: null, error: null, refreshing: false, failures: 0, nextAt: null };

/**
 * The screener poller: fetches every POLL_MS while someone is watching, keeps the last good
 * snapshot through errors and backs off exponentially (30 s → 5 min) until a fetch succeeds.
 */
export function createScreenerPoller(deps: PollerDeps) {
  const store = createStore<DataState>(INITIAL);
  let consumers = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight: AbortController | null = null;

  function schedule(ms: number) {
    if (timer) clearTimeout(timer);
    timer = null;
    if (consumers === 0) return store.set({ ...store.get(), nextAt: null });
    timer = setTimeout(() => void load(), ms);
    store.set({ ...store.get(), nextAt: deps.now() + ms });
  }

  async function load() {
    if (inflight) return;
    if (deps.isHidden()) return schedule(retryDelay(store.get().failures));
    const ctrl = new AbortController();
    inflight = ctrl;
    store.set({ ...store.get(), refreshing: true });
    try {
      const snapshot = await deps.fetchSnapshot(ctrl.signal);
      if (ctrl.signal.aborted) return;
      store.set({ status: "ready", data: snapshot, error: null, refreshing: false, failures: 0, nextAt: null });
      schedule(POLL_MS);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      const warming = err instanceof ApiError && err.status === 503;
      const message = err instanceof ApiError ? err.message : "Can't reach the TradeView server.";
      const prev = store.get();
      const failures = prev.failures + 1;
      // Keep showing the last good result; the header says how old it is and when it retries.
      store.set({ ...prev, status: prev.data ? "ready" : warming ? "warming" : "error", error: message, refreshing: false, failures });
      schedule(warming && !prev.data ? WARMING_RETRY_MS : retryDelay(failures));
    } finally {
      if (inflight === ctrl) inflight = null;
    }
  }

  return {
    get: store.get,
    subscribe: store.subscribe,
    load,
    /** A view started showing the screener; the first one starts polling. Returns its release. */
    acquire() {
      consumers++;
      if (consumers === 1) void load();
      return () => {
        consumers--;
        if (consumers > 0) return;
        if (timer) clearTimeout(timer);
        timer = null;
        inflight?.abort();
        inflight = null;
        store.set({ ...store.get(), refreshing: false, nextAt: null });
      };
    },
    /** The manual "Refresh" button: fetch now, keeping the failure count for the backoff. */
    refresh() {
      if (timer) clearTimeout(timer);
      timer = null;
      void load();
    },
  };
}

const poller = createScreenerPoller({
  fetchSnapshot: (signal) => apiRequest<ScreenerSnapshot>("/api/screener", { signal }),
  isHidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  now: () => Date.now(),
});

const onVisible = () => {
  if (document.visibilityState === "visible") poller.refresh();
};

/** Screener results, polled every 30 s while at least one screener view is mounted and the tab is visible. */
export function useScreenerData() {
  const state = useSyncExternalStore(poller.subscribe, poller.get, poller.get);
  useEffect(() => {
    const release = poller.acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      release();
    };
  }, []);
  return { ...state, refresh: poller.refresh };
}

// --- Freshness --------------------------------------------------------------------------

/** How often the server refreshes its ticker snapshot (TICKER_MS in backend/src/screener/service.ts). */
export const SERVER_REFRESH_MS = 30_000;
/**
 * Age past which data counts as stale. In a normal cycle the age reaches the server cadence plus
 * the client poll plus fetch time (about 60 s), so the margin keeps the badge from flickering.
 */
export const STALE_AFTER_MS = SERVER_REFRESH_MS + POLL_MS + 30_000;

export type Freshness =
  /** Updated within STALE_AFTER_MS. */
  | { kind: "fresh"; ageSec: number }
  /** Older than STALE_AFTER_MS with no error reported (e.g. the tab slept). */
  | { kind: "stale"; ageSec: number }
  /** The last fetch failed: the table shows the last good data. */
  | { kind: "offline"; ageSec: number | null; retryInSec: number | null }
  | { kind: "none" };

/** How fresh the data on screen is, for the header badge. */
export function freshnessOf(s: Pick<DataState, "data" | "error" | "nextAt">, now: number): Freshness {
  const updatedAt = s.data?.updatedAt ?? null;
  const ageSec = updatedAt != null ? Math.max(0, Math.round((now - updatedAt) / 1000)) : null;
  if (s.error && s.data) return { kind: "offline", ageSec, retryInSec: s.nextAt != null ? Math.max(0, Math.ceil((s.nextAt - now) / 1000)) : null };
  if (ageSec == null) return { kind: "none" };
  return ageSec * 1000 > STALE_AFTER_MS ? { kind: "stale", ageSec } : { kind: "fresh", ageSec };
}

/** "8s ago", "3m ago", "2h ago" (seconds below a minute, so the badge never claims "just now"). */
export function agoText(sec: number): string {
  if (sec < 60) return `${sec}s ago`;
  const m = Math.floor(sec / 60);
  return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}

/** "in 45s", "in 4m". */
export const inText = (sec: number) => (sec < 60 ? `in ${sec}s` : `in ${Math.round(sec / 60)}m`);

// --- Scans (persisted, cloud-synced through saveJson) ----------------------------------

export const STORAGE_KEY = "tradeview:screener";

const screens = createStore<ScreenerState>(DEFAULT_STATE);
let screensLoaded = false;

const fromStorage = () => parseState(loadJson<unknown>(STORAGE_KEY, DEFAULT_STATE));

/** Undo/redo for the draft (this session only; not saved). */
const history = createStore<DraftHistory>(EMPTY_HISTORY);

/** Loads saved scans once, on the client, and follows remote (cloud sync) changes after that. */
function ensureScreensLoaded() {
  if (screensLoaded) return;
  screensLoaded = true;
  screens.set(fromStorage());
  onRemoteStateApplied((keys) => {
    if (keys.includes(STORAGE_KEY)) screens.set(fromStorage());
  });
}

function commit(next: ScreenerState) {
  screens.set(next);
  saveJson(STORAGE_KEY, next);
}

/**
 * Applies a change. A change to the draft (conditions or sort) is recorded for undo unless
 * `record` is false (choosing another scan starts its own history).
 */
export function updateScreens(fn: (s: ScreenerState) => ScreenerState, record = true) {
  const prev = screens.get();
  const next = fn(prev);
  if (next === prev) return;
  if (!sameDefinition(prev.draft, next.draft)) history.set(record ? recordDraft(history.get(), prev.draft) : EMPTY_HISTORY);
  commit(next);
}

function step(pick: (h: DraftHistory, current: Draft) => { draft: Draft; history: DraftHistory } | null): boolean {
  const cur = screens.get();
  const r = pick(history.get(), cur.draft);
  if (!r) return false;
  history.set(r.history);
  commit({ ...cur, draft: r.draft });
  return true;
}

/** Undo the last draft change. Returns false when there was nothing to undo. */
export const undoScreens = () => step(undoDraft);
export const redoScreens = () => step(redoDraft);

export function useScreens(): [ScreenerState, typeof updateScreens] {
  const state = useSyncExternalStore(screens.subscribe, screens.get, screens.get);
  useEffect(ensureScreensLoaded, []);
  return [state, updateScreens];
}

export function useDraftHistory() {
  const h = useSyncExternalStore(history.subscribe, history.get, history.get);
  return { canUndo: h.past.length > 0, canRedo: h.future.length > 0, undo: undoScreens, redo: redoScreens };
}

/** For tests: forget the draft history and reset the scans to the defaults. */
export function _resetScreensForTests(state: ScreenerState = DEFAULT_STATE) {
  history.set(EMPTY_HISTORY);
  screens.set(state);
}
