/** localStorage helpers that never throw (private windows, blocked storage, quota). */

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
export const isArray = (v: unknown): v is unknown[] => Array.isArray(v);

/**
 * Reads and parses a stored value. Returns `fallback` when the key is missing, unparsable,
 * or (when a `validate` guard is given) the parsed value fails the guard.
 */
export function loadJson<T>(key: string, fallback: T, validate?: (v: unknown) => v is T): T {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    const parsed: unknown = JSON.parse(raw);
    if (validate && !validate(parsed)) return fallback;
    return parsed as T;
  } catch {
    return fallback;
  }
}

type SaveListener = (key: string) => void;
const saveListeners = new Set<SaveListener>();
const failListeners = new Set<() => void>();

/** Called after every successful saveJson (the cloud sync layer uses this). Returns an unsubscribe. */
export function onSave(listener: SaveListener): () => void {
  saveListeners.add(listener);
  return () => saveListeners.delete(listener);
}

/** Called (throttled) when a saveJson fails, so the UI can tell the user. Returns an unsubscribe. */
export function onSaveFailed(listener: () => void): () => void {
  failListeners.add(listener);
  return () => failListeners.delete(listener);
}

export const SAVE_FAILED_THROTTLE_MS = 60_000;
let lastFailAt = -Infinity;

/** Returns true when the value was stored, false when storage refused it or it could not be serialised. */
export function saveJson(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Only spend the throttle window when someone can actually show the warning.
    const now = Date.now();
    if (failListeners.size > 0 && now - lastFailAt >= SAVE_FAILED_THROTTLE_MS) {
      lastFailAt = now;
      for (const listener of failListeners) listener();
    }
    return false;
  }
  for (const listener of saveListeners) listener(key);
  return true;
}
