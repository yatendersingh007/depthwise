"use client";

import { useEffect, useSyncExternalStore } from "react";
import { fetchMe, type Account } from "@/lib/auth";
import { getSyncState, subscribeSyncState } from "@/lib/cloudSync";

/**
 * Who is signed in, for the alert features. Independent of <AuthProvider> (which may be
 * mounted elsewhere or not at all): it reads /api/auth/me and re-checks whenever cloud sync
 * starts or stops, which is exactly when someone signs in or out.
 */
export type SessionStatus = "loading" | "authenticated" | "anonymous";

export interface Session {
  status: SessionStatus;
  account: Account | null;
}

let session: Session = { status: "loading", account: null };
const listeners = new Set<() => void>();
let started = false;
let inflight: Promise<void> | null = null;

function set(next: Session) {
  if (next.status === session.status && next.account?.user.id === session.account?.user.id && next.account?.plan.id === session.account?.plan.id) {
    return;
  }
  session = next;
  listeners.forEach((fn) => fn());
}

/** Re-reads the session; concurrent calls share one request. */
export function refreshSession(): Promise<void> {
  inflight ??= fetchMe()
    .then((account) => set(account ? { status: "authenticated", account } : { status: "anonymous", account: null }))
    .catch(() => set({ status: "anonymous", account: null }))
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/** Called when an alert request answers 401: the session ended elsewhere. */
export const markSignedOut = () => set({ status: "anonymous", account: null });

function start() {
  if (started || typeof window === "undefined") return;
  started = true;
  void refreshSession();
  let syncing = getSyncState().status !== "off";
  subscribeSyncState(() => {
    const now = getSyncState().status !== "off";
    if (now !== syncing) void refreshSession();
    syncing = now;
  });
  // Plan changes and sign-ins in another tab.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refreshSession();
  });
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
const get = () => session;
const SERVER_SNAPSHOT: Session = { status: "loading", account: null };

export function useSession(): Session {
  useEffect(start, []);
  return useSyncExternalStore(subscribe, get, () => SERVER_SNAPSHOT);
}
