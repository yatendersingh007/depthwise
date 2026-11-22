"use client";

import { useEffect, useSyncExternalStore } from "react";
import { ApiError, apiRequest } from "@/lib/api";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { loadJson, saveJson } from "@/lib/storage";
import {
  DEFAULT_STATE,
  definitionOf,
  deleteScan,
  draftFromParams,
  draftTimeframes,
  draftToParams,
  EMPTY_HISTORY,
  familyOf,
  findScan,
  parseState,
  PRESETS,
  recordDraft,
  redoDraft,
  restoreScan,
  sameDefinition,
  selectScan,
  undoDraft,
  URL_PARAMS,
  type DeletedScan,
  type Draft,
  type DraftHistory,
  type ExtraTf,
  type ScreenerState,
} from "./screens";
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
/** While indicators are still being computed (coverage incomplete), poll this often to show progress. */
export const WARMUP_POLL_MS = 10_000;
/** Share of pairs with candles at which a timeframe counts as loaded (a few pairs never get any). */
export const COVERAGE_DONE = 0.98;

type Coverage = ScreenerSnapshot["coverage"];

/** Pairs with candles on each timeframe in use, as [label, ready, total]; extras the server isn't serving yet count as 0. */
export function coverageOf(c: Coverage, extras: readonly ExtraTf[]): { tf: string; ready: number; total: number }[] {
  const out = [
    { tf: "1h", ready: c.ready1h, total: c.symbols },
    { tf: "4h", ready: c.ready4h, total: c.symbols },
  ];
  if (extras.includes("15m")) out.unshift({ tf: "15m", ready: c.ready15m ?? 0, total: c.symbols });
  if (extras.includes("1d")) out.push({ tf: "1D", ready: c.ready1d ?? 0, total: c.symbols });
  return out;
}

/** Whether some timeframe in use is still loading. */
export const coveragePending = (c: Coverage, extras: readonly ExtraTf[]) => c.symbols > 0 && coverageOf(c, extras).some((x) => x.ready < x.total * COVERAGE_DONE);

/**
 * Timeframes a scan's conditions read that are still being computed, with their progress. While
 * one is filling, pairs without a value yet fail the scan, so an empty result means "not ready"
 * rather than "nothing matches".
 */
export function pendingForConditions(c: Coverage | undefined, fields: Iterable<string>): { tf: string; ready: number; total: number }[] {
  if (!c || c.symbols <= 0) return [];
  const tfs = new Set<string>();
  for (const f of fields) {
    const fam = familyOf(f);
    if (fam) tfs.add(fam.tf === "1d" ? "1D" : fam.tf);
  }
  return coverageOf(c, ["15m", "1d"]).filter((x) => tfs.has(x.tf) && x.ready < x.total * COVERAGE_DONE);
}

/** Delay before the next fetch after `failures` failed fetches in a row: 30 s, 60 s, 120 s, 240 s, then 5 min. */
export const retryDelay = (failures: number) => (failures <= 0 ? POLL_MS : Math.min(POLL_MS * 2 ** (failures - 1), MAX_RETRY_MS));

export interface PollerDeps {
  fetchSnapshot(signal: AbortSignal): Promise<ScreenerSnapshot>;
  /** The page is in a background tab: skip the fetch and check again later. */
  isHidden(): boolean;
  now(): number;
  /** The server is still computing something on screen: poll every WARMUP_POLL_MS instead of POLL_MS. */
  isWarming?(snapshot: ScreenerSnapshot): boolean;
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
      schedule(deps.isWarming?.(snapshot) ? WARMUP_POLL_MS : POLL_MS);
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
    /** Fetch now if a view is showing the screener (e.g. the scan started using another timeframe). */
    refreshIfWatched() {
      if (consumers > 0) this.refresh();
    },
  };
}

/** `/api/screener`, asking for the extra timeframes (15m / 1D) the scan being edited uses. */
export const screenerPath = (extras: readonly ExtraTf[]) => (extras.length ? `/api/screener?tf=${extras.join(",")}` : "/api/screener");

/** Extra timeframes the current draft needs from the server. */
export const neededTimeframes = () => draftTimeframes(screens.get().draft);

const poller = createScreenerPoller({
  fetchSnapshot: (signal) => apiRequest<ScreenerSnapshot>(screenerPath(neededTimeframes()), { signal }),
  isHidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  now: () => Date.now(),
  isWarming: (s) => coveragePending(s.coverage, neededTimeframes()),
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

// --- Scans (persisted, cloud-synced through saveJson, mirrored in the URL) -------------------

export const STORAGE_KEY = "tradeview:screener";

const screens = createStore<ScreenerState>(DEFAULT_STATE);
let screensLoaded = false;

const fromStorage = () => parseState(loadJson<unknown>(STORAGE_KEY, DEFAULT_STATE));

/** Undo/redo for the draft (this session only; not saved). */
const history = createStore<DraftHistory>(EMPTY_HISTORY);

const DEFAULT_DRAFT = definitionOf(PRESETS[0]);

/**
 * The query string with the draft's URL parameters set (other parameters are kept). The default
 * scan ("All pairs" as shipped) leaves the URL clean.
 */
export function searchWithDraft(search: string, draft: Draft): string {
  const params = new URLSearchParams(search);
  const isDefault = sameDefinition(draft, DEFAULT_DRAFT);
  for (const [k, v] of Object.entries(draftToParams(draft))) {
    if (isDefault) params.delete(k);
    else params.set(k, v);
  }
  const s = params.toString();
  return s ? `?${s}` : "";
}

/** The draft a link carries, or null. */
export const draftFromSearch = (search: string) => {
  const params = new URLSearchParams(search);
  return draftFromParams((k) => params.get(k));
};

/**
 * Opens a draft from a link: on the scan it is exactly (if any), otherwise as edits on "All pairs".
 * Unsaved edits of the scan that was open are stashed first, so the link never destroys them.
 */
export function openLinkedDraft(s: ScreenerState, d: Draft): ScreenerState {
  if (sameDefinition(s.draft, d)) return s;
  const match = [...PRESETS, ...s.saved].find((x) => sameDefinition(x, d));
  const next = selectScan(s, match ?? PRESETS[0]);
  return { ...next, draft: match ? definitionOf(match) : d };
}

function writeUrl(draft: Draft) {
  if (typeof window === "undefined") return;
  const { pathname, search, hash } = window.location;
  const next = searchWithDraft(search, draft);
  if (next !== search) window.history.replaceState(window.history.state, "", `${pathname}${next}${hash}`);
}

/** Shows a new state, saves it (unless it came from storage), mirrors the draft in the URL and loads newly used timeframes. */
function commit(next: ScreenerState, persist = true) {
  const before = draftTimeframes(screens.get().draft);
  screens.set(next);
  if (persist) saveJson(STORAGE_KEY, next);
  writeUrl(next.draft);
  if (draftTimeframes(next.draft).some((tf) => !before.includes(tf))) poller.refreshIfWatched();
}

/** Loads saved scans once, on the client (a scan in the URL wins), and follows remote (cloud sync) changes after that. */
function ensureScreensLoaded() {
  if (screensLoaded) return;
  screensLoaded = true;
  const stored = fromStorage();
  const linked = draftFromSearch(window.location.search);
  const state = linked ? openLinkedDraft(stored, linked) : stored;
  commit(state, state !== stored);
  onRemoteStateApplied((keys) => {
    if (keys.includes(STORAGE_KEY)) commit(fromStorage(), false);
  });
}

/**
 * Applies a change. A change to the draft (conditions, sort or columns) is recorded for undo
 * unless `record` is false (choosing another scan starts its own history).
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

/** Switches scans; edits of the scan left behind are stashed, the chosen scan's own come back. */
export function selectScreen(id: string) {
  const screen = findScan(screens.get(), id);
  if (screen) updateScreens((s) => selectScan(s, screen), false);
}

export function useScreens(): [ScreenerState, typeof updateScreens] {
  const state = useSyncExternalStore(screens.subscribe, screens.get, screens.get);
  useEffect(ensureScreensLoaded, []);
  return [state, updateScreens];
}

export function useDraftHistory() {
  const h = useSyncExternalStore(history.subscribe, history.get, history.get);
  return { canUndo: h.past.length > 0, canRedo: h.future.length > 0, undo: undoScreens, redo: redoScreens };
}

// --- Delete with undo ----------------------------------------------------------------------

/** The last deleted scan, until its undo toast is dismissed or times out. */
const deleted = createStore<DeletedScan | null>(null);

/** How long the "Scan deleted · Undo" toast stays. */
export const UNDO_DELETE_MS = 10_000;

/** Deletes a saved scan at once; undoDelete() brings it back while the toast is up. */
export function deleteScreen(id: string): boolean {
  const r = deleteScan(screens.get(), id);
  if (!r) return false;
  updateScreens(() => r.state, false);
  deleted.set(r.deleted);
  // The undo window closes on its own, whether or not the screener is still on screen.
  clearTimeout(deletedTimer);
  deletedTimer = setTimeout(() => {
    if (deleted.get() === r.deleted) deleted.set(null);
  }, UNDO_DELETE_MS);
  return true;
}
let deletedTimer: ReturnType<typeof setTimeout> | undefined;

export function undoDelete(): boolean {
  const d = deleted.get();
  if (!d) return false;
  deleted.set(null);
  updateScreens((s) => restoreScan(s, d), false);
  return true;
}

export const dismissDeleted = () => deleted.set(null);

const noDeleted = () => null;
export const useDeletedScan = () => useSyncExternalStore(deleted.subscribe, deleted.get, noDeleted);

// --- Search text (shared, so it survives switching between the dock and the full view) -------

const query = createStore("");
const noQuery = () => "";

export const getScreenerQuery = query.get;
export const setScreenerQuery = query.set;

export function useScreenerQuery(): [string, (q: string) => void] {
  return [useSyncExternalStore(query.subscribe, query.get, noQuery), setScreenerQuery];
}

/** For tests: forget the draft history, the search and the last delete, and reset the scans. */
export function _resetScreensForTests(state: ScreenerState = DEFAULT_STATE) {
  history.set(EMPTY_HISTORY);
  deleted.set(null);
  query.set("");
  screens.set(state);
}

export const _getScreensForTests = () => screens.get();
