"use client";

import { useEffect, useSyncExternalStore } from "react";
import { ApiError, apiRequest } from "@/lib/api";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { loadJson, saveJson } from "@/lib/storage";
import { DEFAULT_STATE, parseState, type ScreenerState } from "./screens";
import type { ScreenerSnapshot } from "./types";

/**
 * Shared stores for the dock panel and the full view, so both show the same data and
 * screens and only one poller runs.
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
  data: ScreenerSnapshot | null;
  error: string | null;
  refreshing: boolean;
}

const POLL_MS = 30_000;
const WARMING_RETRY_MS = 4000;

const data = createStore<DataState>({ status: "loading", data: null, error: null, refreshing: false });
let consumers = 0;
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let inflight: AbortController | null = null;

function schedule(ms: number) {
  if (pollTimer) clearTimeout(pollTimer);
  pollTimer = consumers > 0 ? setTimeout(() => void load(), ms) : null;
}

async function load() {
  if (inflight) return;
  if (document.visibilityState === "hidden") return schedule(POLL_MS);
  const ctrl = new AbortController();
  inflight = ctrl;
  data.set({ ...data.get(), refreshing: true });
  try {
    const snapshot = await apiRequest<ScreenerSnapshot>("/api/screener", { signal: ctrl.signal });
    data.set({ status: "ready", data: snapshot, error: null, refreshing: false });
    schedule(POLL_MS);
  } catch (err) {
    if (ctrl.signal.aborted) return;
    const warming = err instanceof ApiError && err.status === 503;
    const message = err instanceof ApiError ? err.message : "Can't reach the TradeView server.";
    const prev = data.get();
    // Keep showing the last good result; the header reports the problem.
    data.set({ status: prev.data ? "ready" : warming ? "warming" : "error", data: prev.data, error: message, refreshing: false });
    schedule(warming ? WARMING_RETRY_MS : POLL_MS);
  } finally {
    if (inflight === ctrl) inflight = null;
  }
}

const onVisible = () => {
  if (document.visibilityState === "visible") void load();
};

/** Screener results, polled every 30 s while at least one screener view is mounted and the tab is visible. */
export function useScreenerData() {
  const state = useSyncExternalStore(data.subscribe, data.get, data.get);
  useEffect(() => {
    consumers++;
    if (consumers === 1) {
      document.addEventListener("visibilitychange", onVisible);
      void load();
    }
    return () => {
      consumers--;
      if (consumers > 0) return;
      document.removeEventListener("visibilitychange", onVisible);
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = null;
      inflight?.abort();
      inflight = null;
    };
  }, []);
  return { ...state, refresh: () => void load() };
}

// --- Screens (persisted, cloud-synced through saveJson) ----------------------------------

export const STORAGE_KEY = "tradeview:screener";

const screens = createStore<ScreenerState>(DEFAULT_STATE);
let screensLoaded = false;

const fromStorage = () => parseState(loadJson<unknown>(STORAGE_KEY, DEFAULT_STATE));

/** Loads saved screens once, on the client, and follows remote (cloud sync) changes after that. */
function ensureScreensLoaded() {
  if (screensLoaded) return;
  screensLoaded = true;
  screens.set(fromStorage());
  onRemoteStateApplied((keys) => {
    if (keys.includes(STORAGE_KEY)) screens.set(fromStorage());
  });
}

export function useScreens(): [ScreenerState, (update: (s: ScreenerState) => ScreenerState) => void] {
  const state = useSyncExternalStore(screens.subscribe, screens.get, screens.get);
  useEffect(ensureScreensLoaded, []);
  const update = (fn: (s: ScreenerState) => ScreenerState) => {
    const next = fn(screens.get());
    screens.set(next);
    saveJson(STORAGE_KEY, next);
  };
  return [state, update];
}
