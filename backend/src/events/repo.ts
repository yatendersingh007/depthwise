import type { DatabaseSync, StatementSync } from "node:sqlite";
import { cleanProps, EVENTS, type EventName } from "./catalog.js";

export const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Writes funnel steps. `record` never throws: measuring must not break the request it rides on, and a
 * database part-way through its migrations (some tests) has no events table.
 */
export function eventsRepo(db: DatabaseSync) {
  let insert: StatementSync | undefined;
  return {
    /** True when this call stored a new row (false: already counted, or it could not be written). */
    record(userId: string, name: EventName, props?: unknown, now = Date.now()): boolean {
      try {
        insert ??= db.prepare("INSERT OR IGNORE INTO events (user_id, name, dedupe_key, props, created_at) VALUES (?, ?, ?, ?, ?)");
        const key = EVENTS[name].repeat === "once" ? "once" : utcDay(now);
        const clean = cleanProps(props);
        return insert.run(userId, name, key, clean ? JSON.stringify(clean) : null, now).changes > 0;
      } catch (err) {
        console.warn(`[events] could not record ${name}:`, err instanceof Error ? err.message : err);
        return false;
      }
    },
  };
}

export type EventsRepo = ReturnType<typeof eventsRepo>;
