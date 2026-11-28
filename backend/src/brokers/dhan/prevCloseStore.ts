import type { DatabaseSync } from "node:sqlite";
import { addDays, istDate } from "./time.js";

/**
 * Previous closes that survive a restart (migration 048_dhan_prev_close.sql).
 *
 * A day-change column needs each instrument's previous close, and Dhan has no bulk call for it:
 * after the close its quote carries today's close, not yesterday's. So the value is kept, per
 * login (one login's reads are never served to another), instrument and IST trading date: a new
 * session is a new key, and the close rolls over by itself when the next session opens.
 *
 * Two sources write here, and both mean "the close the change of `sessionDate` is measured from":
 *   - "quote": captured for free from a quote answered while the session is open (history.ts
 *     prevCloseFromQuote), for the whole listed universe in a few calls;
 *   - "history": the last daily bar before the session, one call per instrument (history.ts
 *     previousClose), the only source when the server was down while the market was open.
 * A "history" value replaces a "quote" one (it is the exchange's own close); never the other way.
 *
 * Reads never touch SQLite per row: a (login, date) is loaded once into memory, writes go through.
 */

export type PrevCloseSource = "quote" | "history";

/** Sessions older than this many days are deleted. */
export const PREV_CLOSE_KEEP_DAYS = 14;

interface Held {
  value: number;
  source: PrevCloseSource;
}

export class PrevCloseStore {
  private readonly days = new Map<string, Map<string, Held>>();

  /** `db` null keeps everything in memory (tests, or a server without a database). */
  constructor(
    private readonly db: DatabaseSync | null,
    private readonly now: () => number = Date.now,
  ) {
    this.prune();
  }

  private day(login: string, date: string): Map<string, Held> {
    const key = `${login}|${date}`;
    let m = this.days.get(key);
    if (!m) {
      m = new Map();
      if (this.db) {
        const rows = this.db.prepare("SELECT instrument, prev_close, source FROM dhan_prev_close WHERE login = ? AND session_date = ?").all(login, date) as { instrument: string; prev_close: number; source: string }[];
        for (const r of rows) m.set(r.instrument, { value: r.prev_close, source: r.source === "quote" ? "quote" : "history" });
      }
      // A day's rows are loaded once; keep a few days, not every day the process has seen.
      if (this.days.size >= 8) this.days.delete(this.days.keys().next().value!);
      this.days.set(key, m);
    }
    return m;
  }

  /** The previous close of `instrument` ("NSE_EQ:2885") for the session `date`, or undefined when not known. */
  get(login: string, instrument: string, date: string): number | undefined {
    return this.day(login, date).get(instrument)?.value;
  }

  /** How many instruments have a close for that session. */
  count(login: string, date: string): number {
    return this.day(login, date).size;
  }

  /** Stores one close; false when it was not written (not positive, or a quote value over a history one). */
  put(login: string, instrument: string, date: string, value: number, source: PrevCloseSource): boolean {
    return this.putMany(login, date, [[instrument, value]], source) > 0;
  }

  /** Stores several closes of one session in one transaction; returns how many were written. */
  putMany(login: string, date: string, rows: readonly (readonly [string, number])[], source: PrevCloseSource): number {
    const m = this.day(login, date);
    const fresh: [string, number][] = [];
    for (const [instrument, value] of rows) {
      if (!(value > 0) || !Number.isFinite(value)) continue;
      const have = m.get(instrument);
      if (have && have.value === value && have.source === source) continue;
      if (have?.source === "history" && source === "quote") continue;
      m.set(instrument, { value, source });
      fresh.push([instrument, value]);
    }
    if (this.db && fresh.length) {
      const at = this.now();
      const stmt = this.db.prepare("INSERT OR REPLACE INTO dhan_prev_close (login, session_date, instrument, prev_close, source, updated_at) VALUES (?, ?, ?, ?, ?, ?)");
      this.db.exec("BEGIN");
      try {
        for (const [instrument, value] of fresh) stmt.run(login, date, instrument, value, source, at);
        this.db.exec("COMMIT");
      } catch (err) {
        this.db.exec("ROLLBACK");
        throw err;
      }
    }
    return fresh.length;
  }

  /** Deletes sessions older than PREV_CLOSE_KEEP_DAYS (IST dates). */
  prune(): void {
    if (!this.db) return;
    const cutoff = addDays(istDate(this.now()), -PREV_CLOSE_KEEP_DAYS);
    this.db.prepare("DELETE FROM dhan_prev_close WHERE session_date < ?").run(cutoff);
  }
}
