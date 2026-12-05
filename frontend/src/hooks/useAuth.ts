"use client";

import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import * as authApi from "@/lib/auth";
import type { Account, Plan, User } from "@/lib/auth";
import { disablePush } from "@/features/server-alerts/push";
import {
  clearSyncedLocalState,
  flushCloudSync,
  getSyncState,
  hasUnsyncedChanges,
  startCloudSync,
  stopCloudSync,
  subscribeSyncState,
  type SyncState,
} from "@/lib/cloudSync";
import { onSessionEnded } from "@/lib/sessionEnd";
import { signOut } from "@/lib/signOut";
import { setTrackedUser, track } from "@/lib/track";

export type AuthStatus = "loading" | "authenticated" | "anonymous";

export interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  plan: Plan | null;
  /** Why the session couldn't be checked (backend unreachable); the app keeps working locally. */
  error: string | null;
  sync: SyncState;
  /** These reject with ApiError (status + server message) for the UI to show. */
  login(email: string, password: string): Promise<Account>;
  register(email: string, password: string, displayName?: string): Promise<Account>;
  /**
   * Pushes pending sync changes, unsubscribes this device from push alerts, ends the session and
   * clears the account's synced data from this browser (device-only preferences stay).
   */
  logout(): Promise<void>;
  /** Re-reads the session (e.g. after `?auth=google` or a plan change). */
  refresh(): Promise<void>;
  /** Checks the session is still alive (signing out if not), then pushes pending sync changes. */
  syncNow(): Promise<void>;
  /** Counts sessions that ended on the server while this tab was signed in (e.g. a password reset elsewhere). */
  sessionEnded: number;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Session state + cloud sync for its children. Mount once near the root. */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [account, setAccount] = useState<Account | null>(null);
  const [status, setStatus] = useState<AuthStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const sync = useSyncExternalStore(subscribeSyncState, getSyncState, getSyncState);

  const apply = useCallback((next: Account | null) => {
    setAccount(next);
    setStatus(next ? "authenticated" : "anonymous");
    setError(null);
  }, []);

  const refresh = useCallback(async () => {
    try {
      apply(await authApi.fetchMe());
    } catch (err) {
      setAccount(null);
      setStatus("anonymous");
      setError(err instanceof Error ? err.message : "Could not reach the server");
    }
  }, [apply]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // The session ended elsewhere (a password reset signs out every device): sign this tab out too.
  const statusRef = useRef(status);
  useEffect(() => {
    statusRef.current = status;
  }, [status]);
  const [sessionEnded, setSessionEnded] = useState(0);
  const checking = useRef(false);
  const endSession = useCallback(
    async (confirm: boolean) => {
      if (statusRef.current !== "authenticated") return;
      if (confirm) {
        // One 401 might be a race with a fresh sign-in: believe the server's /me.
        if (checking.current) return;
        checking.current = true;
        try {
          if (await authApi.fetchMe()) return;
        } catch {
          return; // unreachable: can't tell, keep the session
        } finally {
          checking.current = false;
        }
        if (statusRef.current !== "authenticated") return;
      }
      statusRef.current = "anonymous";
      apply(null);
      setSessionEnded((n) => n + 1);
    },
    [apply],
  );
  useEffect(() => onSessionEnded(() => void endSession(true)), [endSession]);

  const userId = account?.user.id;
  // Product measurement (lib/track.ts): the account is known, and it opened the app (counted once a day server-side).
  useEffect(() => {
    setTrackedUser(status === "loading" ? undefined : (userId ?? null));
    if (userId) track("app_open");
  }, [status, userId]);
  useEffect(() => {
    if (!userId) return;
    // Sync already stopped itself on the 401: no need to ask /me again.
    startCloudSync(userId, { onUnauthorized: () => void endSession(false) });
    // Leaves localStorage as is; unpushed edits stay newer locally and win at the next pull by the
    // same account. Another account signing in here drops them first (cloudSync.ts).
    return stopCloudSync;
  }, [userId, endSession]);

  const syncNow = useCallback(async () => {
    // Nothing pending means no request, so first make sure the session is still alive.
    const me = await authApi.fetchMe();
    if (!me) {
      await endSession(false);
      return;
    }
    await flushCloudSync();
  }, [endSession]);

  const login = useCallback(
    async (email: string, password: string) => {
      const next = await authApi.login(email, password);
      apply(next);
      return next;
    },
    [apply],
  );

  const register = useCallback(
    async (email: string, password: string, displayName?: string) => {
      const next = await authApi.register(email, password, displayName);
      apply(next);
      return next;
    },
    [apply],
  );

  const logout = useCallback(async () => {
    await signOut({
      flushSync: flushCloudSync,
      removePush: disablePush,
      endServerSession: authApi.logout,
      stopSync: stopCloudSync,
      hasUnsyncedChanges,
      clearLocal: clearSyncedLocalState,
    });
    apply(null);
  }, [apply]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user: account?.user ?? null,
      plan: account?.plan ?? null,
      error,
      sync,
      login,
      register,
      logout,
      refresh,
      syncNow,
      sessionEnded,
    }),
    [status, account, error, sync, login, register, logout, refresh, syncNow, sessionEnded],
  );

  return createElement(AuthContext.Provider, { value }, children);
}

/** The auth context; must be used inside <AuthProvider>. */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
