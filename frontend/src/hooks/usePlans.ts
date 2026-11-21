"use client";

import { useEffect, useSyncExternalStore } from "react";
import { fetchPlans, type Plan } from "@/lib/auth";

export interface PlansState {
  plans: Plan[] | null;
  loading: boolean;
  error: string | null;
}

// The catalogue rarely changes, so one fetch is shared by every caller for the page's lifetime.
let state: PlansState = { plans: null, loading: false, error: null };
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const SERVER_STATE: PlansState = { plans: null, loading: true, error: null };

function set(next: PlansState) {
  state = next;
  listeners.forEach((fn) => fn());
}

/** Fetches the plan catalogue unless it is loaded or loading. */
export function loadPlans(force = false): Promise<void> {
  if (inflight || (state.plans && !force)) return inflight ?? Promise.resolve();
  set({ ...state, loading: true, error: null });
  inflight = fetchPlans()
    .then((plans) => set({ plans, loading: false, error: null }))
    .catch((err: unknown) =>
      set({ ...state, loading: false, error: err instanceof TypeError ? "Can't reach the server" : err instanceof Error ? err.message : "Could not load plans" }),
    )
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** The plan catalogue from /api/plans, plus `retry()` for the error state. */
export function usePlans(): PlansState & { retry: () => void } {
  const snapshot = useSyncExternalStore(subscribe, () => state, () => SERVER_STATE);
  useEffect(() => {
    void loadPlans();
  }, []);
  return { ...snapshot, loading: snapshot.loading || (!snapshot.plans && !snapshot.error), retry: () => void loadPlans(true) };
}
