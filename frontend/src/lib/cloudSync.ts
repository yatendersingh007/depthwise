import { ApiError, apiRequest } from "./api";
import { onSave } from "./storage";

/**
 * Cloud sync of localStorage state for signed-in users, on top of lib/storage.ts.
 *
 * Every `tradeview:*` key written through saveJson is mirrored to /api/state. localStorage stays
 * what the app reads; when signed out nothing changes except that edits are timestamped.
 *
 * - A journal records when each key's value last changed locally (signed in or not). A key seen
 *   for the first time counts as old, so a fresh browser's defaults never beat cloud data.
 * - Sign-in pulls server state and merges per key: the server wins unless the local value changed
 *   since the last sync and that change is newer than the server copy. Keys only present locally
 *   are uploaded, so the first sign-in uploads the browser's existing state.
 * - Local changes are pushed after a short debounce with optimistic concurrency (version); a 409
 *   is resolved with the same newest-wins rule.
 * - Network or server errors retry with backoff and on the `online` event. Values the server
 *   rejects (too large, over quota) are not retried until they change.
 * - When server values replace local ones, `STATE_SYNC_EVENT` fires on window with `{ keys }`
 *   (see onRemoteStateApplied). Every owner of a synced key must reload from localStorage on it:
 *   a view that keeps the old value and saves it later stamps it as a new local edit, and that
 *   stale copy is then pushed over the other device's data.
 *
 * Local edit times are compared with server times, so large clock skew can pick the wrong side.
 * Local state belongs to the account that last synced it (Meta.userId). A different account signing
 * in never receives it: it is dropped before the first pull (see SyncSession's constructor) and
 * signing out clears it (see clearSyncedLocalState). State saved while nobody was ever signed in
 * on this browser has no owner and is uploaded on the first sign-in, as before.
 */

const SYNC_PREFIX = "tradeview:";
// Outside SYNC_PREFIX so they are never synced themselves.
const JOURNAL_KEY = "tradeview-sync:journal";
const META_KEY = "tradeview-sync:meta";
const KEY_RE = /^[a-z][a-z0-9._:-]{0,63}$/; // backend STATE_KEY_RE
const PUSH_DEBOUNCE_MS = 1500;
const RETRY_MIN_MS = 5000;
const RETRY_MAX_MS = 60_000;

export const STATE_SYNC_EVENT = "tradeview:state-sync";
export interface StateSyncDetail {
  keys: string[];
}

export type SyncStatus = "off" | "syncing" | "synced" | "offline" | "error";
export interface SyncState {
  status: SyncStatus;
  lastSyncedAt: number | null;
  error: string | null;
}

interface ServerItem {
  value: unknown;
  version: number;
  updatedAt: number;
}

/** Per key: hash of the current local value and when it last changed (0 = unknown, treated as old). */
type Journal = Record<string, { hash: string; at: number }>;

interface KeyMeta {
  /** Server version the synced value has (0 = not on the server). */
  version: number;
  /** Hash of the value last known to equal the server's. */
  hash: string | null;
  /** Hash of a value the server rejected, so it isn't retried until it changes. */
  rejected?: string;
}

interface Meta {
  userId: string;
  keys: Record<string, KeyMeta>;
}

/**
 * `tradeview:` keys that belong to this device, not the account: plain strings that are never
 * JSON, so they are not synced and survive a sign-out (theme, equity chart unit).
 */
const DEVICE_ONLY_KEYS: ReadonlySet<string> = new Set(["tradeview:theme", "tradeview:strategy-lab-equity-unit"]);

const isSyncedKey = (key: string) => key.startsWith(SYNC_PREFIX) && KEY_RE.test(key) && !DEVICE_ONLY_KEYS.has(key);

/** FNV-1a plus length; only used to tell whether a value changed. */
function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36) + "." + s.length.toString(36);
}

function readRaw(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, raw: string | null) {
  try {
    if (raw == null) localStorage.removeItem(key);
    else localStorage.setItem(key, raw);
  } catch {}
}

function readObject<T>(key: string): T | null {
  try {
    const v: unknown = JSON.parse(readRaw(key) ?? "null");
    return v && typeof v === "object" ? (v as T) : null;
  } catch {
    return null;
  }
}

function localKeys(): string[] {
  try {
    return Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter(
      (k): k is string => k != null && isSyncedKey(k),
    );
  } catch {
    return [];
  }
}

// ---- local edit journal (active whenever this module is loaded) ----

function recordLocal(key: string, raw: string | null, at: number) {
  const journal = readObject<Journal>(JOURNAL_KEY) ?? {};
  if (raw == null) delete journal[key];
  else journal[key] = { hash: hash(raw), at };
  writeRaw(JOURNAL_KEY, JSON.stringify(journal));
}

onSave((key) => {
  if (!isSyncedKey(key)) return;
  const raw = readRaw(key);
  if (raw == null) return;
  const prev = readObject<Journal>(JOURNAL_KEY)?.[key];
  if (prev?.hash === hash(raw)) return;
  recordLocal(key, raw, prev ? Date.now() : 0);
});

const localEditTime = (key: string) => readObject<Journal>(JOURNAL_KEY)?.[key]?.at ?? 0;

// ---- status store (for useSyncExternalStore) ----

let state: SyncState = { status: "off", lastSyncedAt: null, error: null };
const stateListeners = new Set<() => void>();

function setState(patch: Partial<SyncState>) {
  state = { ...state, ...patch };
  for (const l of stateListeners) l();
}

export const getSyncState = () => state;

export function subscribeSyncState(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

/** Subscribes to server values replacing local ones. Returns an unsubscribe. */
export function onRemoteStateApplied(listener: (keys: string[]) => void): () => void {
  const handler = (e: Event) => listener((e as CustomEvent<StateSyncDetail>).detail.keys);
  window.addEventListener(STATE_SYNC_EVENT, handler);
  return () => window.removeEventListener(STATE_SYNC_EVENT, handler);
}

// ---- engine ----

class SyncSession {
  private readonly meta: Meta;
  private pulled = false;
  private stopped = false;
  private pushTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDelay = RETRY_MIN_MS;
  private running: Promise<void> = Promise.resolve();
  private readonly unsubscribeSave: () => void;
  private readonly onOnline = () => this.kick();

  constructor(
    private readonly userId: string,
    private readonly onUnauthorized?: () => void,
  ) {
    const stored = readObject<Meta>(META_KEY);
    // Another account's synced state must not reach this one (nor its versions mean anything here).
    if (stored?.userId && stored.userId !== userId) clearSyncedLocalState();
    this.meta = stored?.userId === userId && stored.keys ? stored : { userId, keys: {} };
    this.unsubscribeSave = onSave((key) => {
      if (isSyncedKey(key) && this.pulled) this.schedulePush();
    });
    window.addEventListener("online", this.onOnline);
  }

  start() {
    this.kick();
  }

  stop() {
    this.stopped = true;
    this.unsubscribeSave();
    window.removeEventListener("online", this.onOnline);
    clearTimeout(this.pushTimer);
    clearTimeout(this.retryTimer);
  }

  /** Pushes pending changes now (e.g. before signing out). */
  flush(): Promise<void> {
    clearTimeout(this.pushTimer);
    return this.enqueue(() => this.push());
  }

  private schedulePush() {
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.kick(), PUSH_DEBOUNCE_MS);
  }

  /** Runs the next needed step: the initial pull until it succeeds, then pushes. */
  private kick() {
    clearTimeout(this.retryTimer);
    void this.enqueue(() => (this.pulled ? this.push() : this.pull()));
  }

  /** Serializes network work so pulls and pushes never overlap. */
  private enqueue(task: () => Promise<void>): Promise<void> {
    this.running = this.running.then(() => (this.stopped ? undefined : task()));
    return this.running;
  }

  private saveMeta() {
    writeRaw(META_KEY, JSON.stringify(this.meta));
  }

  private isDirty(key: string, raw: string): boolean {
    const m = this.meta.keys[key];
    const h = hash(raw);
    if (h === m?.rejected) return false;
    return !m || m.version === 0 || h !== m.hash;
  }

  private takeServer(key: string, item: ServerItem) {
    const raw = JSON.stringify(item.value);
    writeRaw(key, raw);
    recordLocal(key, raw, item.updatedAt);
    this.meta.keys[key] = { version: item.version, hash: hash(raw) };
  }

  private announce(applied: string[]) {
    if (applied.length === 0) return;
    window.dispatchEvent(new CustomEvent<StateSyncDetail>(STATE_SYNC_EVENT, { detail: { keys: applied } }));
  }

  /** Handles auth loss and transient failures; returns false for other client errors (4xx). */
  private handleFailure(err: unknown): boolean {
    if (err instanceof ApiError && err.status === 401) {
      this.stop();
      setState({ status: "error", error: "Session expired" });
      this.onUnauthorized?.();
      return true;
    }
    if (err instanceof ApiError && err.status < 500) return false;
    setState({ status: "offline", error: null });
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.kick(), this.retryDelay);
    this.retryDelay = Math.min(this.retryDelay * 2, RETRY_MAX_MS);
    return true;
  }

  private async pull() {
    setState({ status: "syncing", error: null });
    let items: Record<string, ServerItem>;
    try {
      items = (await apiRequest<{ items: Record<string, ServerItem> }>("/api/state")).items;
    } catch (err) {
      if (!this.handleFailure(err)) setState({ status: "error", error: err instanceof Error ? err.message : "Sync failed" });
      return;
    }
    if (this.stopped) return;

    const keys = new Set([...Object.keys(items).filter(isSyncedKey), ...localKeys()]);
    const applied: string[] = [];
    for (const key of keys) {
      const server = items[key];
      const raw = readRaw(key);
      const m = this.meta.keys[key];
      if (server) {
        const serverHash = hash(JSON.stringify(server.value));
        const changedLocally = raw != null && hash(raw) !== m?.hash;
        if (raw != null && hash(raw) === serverHash) {
          this.meta.keys[key] = { version: server.version, hash: serverHash };
        } else if (changedLocally && localEditTime(key) > server.updatedAt) {
          this.meta.keys[key] = { version: server.version, hash: m?.hash ?? null }; // pushed below
        } else {
          this.takeServer(key, server);
          applied.push(key);
        }
      } else if (raw != null) {
        if (m && m.version > 0 && hash(raw) === m.hash) {
          // Was synced, unchanged here, now gone from the server: deleted on another device.
          writeRaw(key, null);
          recordLocal(key, null, 0);
          applied.push(key);
        }
        this.meta.keys[key] = { version: 0, hash: null };
      }
    }
    for (const key of Object.keys(this.meta.keys)) {
      if (!keys.has(key) || readRaw(key) == null) delete this.meta.keys[key];
    }

    this.saveMeta();
    this.pulled = true;
    this.announce(applied);
    await this.push();
  }

  private async push() {
    if (!this.pulled) return;
    const dirty = localKeys().flatMap((key) => {
      const raw = readRaw(key);
      return raw != null && this.isDirty(key, raw) ? [{ key, raw }] : [];
    });
    if (dirty.length > 0) setState({ status: "syncing", error: null });
    let rejected: string | null = null;

    for (const { key, raw } of dirty) {
      const sentHash = hash(raw);
      const m = (this.meta.keys[key] ??= { version: 0, hash: null });
      let value: unknown;
      try {
        value = JSON.parse(raw);
      } catch {
        m.rejected = sentHash; // corrupted local value: keep it local
        continue;
      }
      // A second attempt happens only after a 409 where the local copy is newer.
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await apiRequest<{ version: number }>(`/api/state/${encodeURIComponent(key)}`, {
            method: "PUT",
            json: { value, version: m.version },
          });
          m.version = res.version;
          m.hash = sentHash;
          delete m.rejected;
          break;
        } catch (err) {
          if (err instanceof ApiError && err.status === 409) {
            const current = (err.body as { current?: ServerItem | null } | undefined)?.current ?? null;
            if (current && localEditTime(key) <= current.updatedAt) {
              this.takeServer(key, current);
              this.saveMeta();
              // Announce before awaiting the next request, so owners reload before they can save over it.
              this.announce([key]);
              break;
            }
            m.version = current?.version ?? 0;
            continue;
          }
          if (this.handleFailure(err)) {
            this.saveMeta();
            return;
          }
          m.rejected = sentHash;
          rejected = err instanceof Error ? err.message : "Sync rejected";
          break;
        }
      }
    }

    this.saveMeta();
    this.retryDelay = RETRY_MIN_MS;
    if (rejected) setState({ status: "error", error: rejected });
    else setState({ status: "synced", lastSyncedAt: Date.now(), error: null });
    // Values edited while the requests were in flight.
    if (localKeys().some((key) => this.isDirty(key, readRaw(key) ?? ""))) this.schedulePush();
  }
}

/**
 * Removes this browser's copy of the synced state (every synced key, the edit journal and the sync
 * meta) and tells views to reload, so they fall back to their defaults. Device-only preferences stay.
 * Call it after sync has stopped: a view saving its defaults must not be pushed to the account.
 */
export function clearSyncedLocalState() {
  const keys = localKeys();
  for (const key of keys) writeRaw(key, null);
  writeRaw(JOURNAL_KEY, null);
  writeRaw(META_KEY, null);
  if (keys.length > 0) window.dispatchEvent(new CustomEvent<StateSyncDetail>(STATE_SYNC_EVENT, { detail: { keys } }));
}

/** True when a synced key holds a value the server has not accepted yet (or rejected). */
export function hasUnsyncedChanges(): boolean {
  const meta = readObject<Meta>(META_KEY);
  return localKeys().some((key) => {
    const raw = readRaw(key);
    const m = meta?.keys?.[key];
    return raw != null && (!m || m.version === 0 || hash(raw) !== m.hash);
  });
}

let session: SyncSession | null = null;

/** Starts syncing for `userId` (call after sign-in or when a session is restored). */
export function startCloudSync(userId: string, options: { onUnauthorized?: () => void } = {}) {
  stopCloudSync();
  session = new SyncSession(userId, options.onUnauthorized);
  session.start();
}

/** Pushes anything pending; resolves when done (or immediately when not syncing). */
export const flushCloudSync = (): Promise<void> => session?.flush() ?? Promise.resolve();

/** Stops syncing; localStorage keeps working as before. */
export function stopCloudSync() {
  session?.stop();
  session = null;
  setState({ status: "off", error: null });
}
