"use client";

import { useEffect, useRef, useSyncExternalStore } from "react";
import { apiRequest } from "@/lib/api";
import { NO_INDIA, parseIndiaStatus, type IndiaStatus } from "@/lib/indianData";
import { useAuth } from "./useAuth";
import { restartMarketSocket } from "./useMarketSocket";

/**
 * Whether this visitor gets Indian market data (GET /api/brokers/dhan/status), and a version that
 * changes when it may have changed (sign-in, sign-out). Charts, the watchlist and the header quote
 * read the version to try a refused DHAN symbol again exactly once per change: never on a timer.
 */

let status: IndiaStatus = NO_INDIA;
/** Bumped whenever who is asking changes; refused Indian data is fetched again on a new version. */
let version = 0;
let inflight: Promise<IndiaStatus> | null = null;
const subscribers = new Set<() => void>();
const notify = () => subscribers.forEach((fn) => fn());

function subscribe(fn: () => void) {
  subscribers.add(fn);
  return () => subscribers.delete(fn);
}

/** Reads the status once (concurrent callers share the request). Failures leave "not available". */
export function loadIndiaStatus(): Promise<IndiaStatus> {
  inflight ??= apiRequest<unknown>("/api/brokers/dhan/status")
    .then((body) => parseIndiaStatus(body))
    .catch(() => NO_INDIA)
    .then((next) => {
      status = next;
      notify();
      return next;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export const getIndiaStatus = () => status;
export const getIndiaVersion = () => version;

/** The current status (loaded on first use). */
export function useIndiaStatus(): IndiaStatus {
  useEffect(() => {
    void loadIndiaStatus();
  }, []);
  return useSyncExternalStore(subscribe, getIndiaStatus, () => NO_INDIA);
}

/** Changes when Indian data should be asked for again (sign-in or sign-out). */
export function useIndiaVersion(): number {
  return useSyncExternalStore(subscribe, getIndiaVersion, () => 0);
}

/**
 * Mount once (page): when the signed-in user changes, reconnect the market socket (the server reads
 * who is asking when it opens), re-read the status and bump the version so refused Indian charts,
 * rows and quotes try once more.
 */
export function useIndiaAccessSync() {
  const auth = useAuth();
  const userId = auth.status === "loading" ? undefined : (auth.user?.id ?? null);
  const last = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (userId === undefined) return;
    const prev = last.current;
    last.current = userId;
    if (prev === undefined) {
      void loadIndiaStatus();
      return;
    }
    if (prev === userId) return;
    restartMarketSocket();
    version += 1;
    notify();
    void loadIndiaStatus();
  }, [userId]);
}
