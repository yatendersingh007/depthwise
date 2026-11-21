import type { DatabaseSync } from "node:sqlite";

export interface StateItem {
  key: string;
  value: unknown;
  version: number;
  updatedAt: number;
}

interface StateRow {
  key: string;
  value: string;
  version: number;
  updated_at: number;
}

const toItem = (r: StateRow): StateItem => ({
  key: r.key,
  value: JSON.parse(r.value),
  version: r.version,
  updatedAt: r.updated_at,
});

export type PutResult =
  | { ok: true; item: StateItem }
  /** `current` is undefined when the key does not exist (any more). */
  | { ok: false; current?: StateItem };

export function userStateRepo(db: DatabaseSync) {
  const list = db.prepare("SELECT key, value, version, updated_at FROM user_state WHERE user_id = ? ORDER BY key");
  const one = db.prepare("SELECT key, value, version, updated_at FROM user_state WHERE user_id = ? AND key = ?");
  const insert = db.prepare(
    `INSERT INTO user_state (user_id, key, value, version, updated_at) VALUES (?, ?, ?, 1, ?)
     ON CONFLICT (user_id, key) DO NOTHING`,
  );
  const update = db.prepare(
    `UPDATE user_state SET value = ?, version = version + 1, updated_at = ?
     WHERE user_id = ? AND key = ? AND version = ?`,
  );
  const remove = db.prepare("DELETE FROM user_state WHERE user_id = ? AND key = ?");
  const removeVersion = db.prepare("DELETE FROM user_state WHERE user_id = ? AND key = ? AND version = ?");
  const usage = db.prepare(
    "SELECT COUNT(*) AS keys, COALESCE(SUM(LENGTH(CAST(value AS BLOB))), 0) AS bytes FROM user_state WHERE user_id = ?",
  );
  const size = db.prepare("SELECT LENGTH(CAST(value AS BLOB)) AS bytes FROM user_state WHERE user_id = ? AND key = ?");

  const get = (userId: string, key: string) => {
    const r = one.get(userId, key) as unknown as StateRow | undefined;
    return r && toItem(r);
  };

  return {
    list: (userId: string) => (list.all(userId) as unknown as StateRow[]).map(toItem),
    get,
    /**
     * Writes `json` (already serialized) if the stored version equals `expectedVersion`
     * (0 = the key must not exist yet). Otherwise reports the conflict and the current item.
     */
    put(userId: string, key: string, json: string, expectedVersion: number): PutResult {
      const now = Date.now();
      const changes =
        expectedVersion === 0
          ? insert.run(userId, key, json, now).changes
          : update.run(json, now, userId, key, expectedVersion).changes;
      const item = get(userId, key);
      return Number(changes) === 1 && item ? { ok: true, item } : { ok: false, current: item };
    },
    /** Deletes the key; with `expectedVersion`, only if it still has that version. Returns false on a version mismatch. */
    delete(userId: string, key: string, expectedVersion?: number): boolean {
      if (expectedVersion === undefined) {
        remove.run(userId, key);
        return true;
      }
      return Number(removeVersion.run(userId, key, expectedVersion).changes) === 1 || !get(userId, key);
    },
    usage(userId: string): { keys: number; bytes: number } {
      const r = usage.get(userId) as { keys: number; bytes: number };
      return { keys: Number(r.keys), bytes: Number(r.bytes) };
    },
    /** Stored byte size of one key, 0 if absent. */
    sizeOf: (userId: string, key: string) => Number((size.get(userId, key) as { bytes?: number } | undefined)?.bytes ?? 0),
  };
}

export type UserStateRepo = ReturnType<typeof userStateRepo>;
