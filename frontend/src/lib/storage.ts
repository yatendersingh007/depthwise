/** localStorage helpers that never throw (private windows, blocked storage, quota). */
export function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

type SaveListener = (key: string) => void;
const saveListeners = new Set<SaveListener>();

/** Called after every successful saveJson (the cloud sync layer uses this). Returns an unsubscribe. */
export function onSave(listener: SaveListener): () => void {
  saveListeners.add(listener);
  return () => saveListeners.delete(listener);
}

export function saveJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    return;
  }
  for (const listener of saveListeners) listener(key);
}
