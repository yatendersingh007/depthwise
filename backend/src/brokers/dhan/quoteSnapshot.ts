import { createHash } from "node:crypto";
import { getCalendar, isOpen } from "../../calendar/calendar.js";
import { outsideScope, type Caller } from "./caller.js";
import type { QuoteRow } from "./history.js";
import type { DhanInstrument } from "./instruments.js";
import { MAX_QUOTE_BATCH } from "./quotes.js";

/**
 * One shared, periodically refreshed set of quotes per instrument list, for the licensed public feed.
 *
 * With the public feed every visitor is served from the owner's one Dhan login, whose quote budget is
 * 60 calls a minute. Letting each visitor's list read fetch its own rows made the spend grow with the
 * visitors (and anyone anonymous could drain it). Here the server asks Dhan on its own clock instead:
 * every `openMs` while an exchange of the list is open and every `closedMs` while all are shut, one
 * refresh per list however many people read it. Visitors only read what the last refresh left, so the
 * upstream spend does not depend on how many of them there are or how often they poll.
 *
 * A list (keyed by its instruments) joins on its first read, which fills it once (that first read is
 * billed to its caller, as any quote call is) and starts the timer; it leaves after `idleMs` unread, and
 * the timer stops when none is left or the feed is no longer public. Refreshes run at background
 * priority, so they never take a signed-in user's or the owner's interactive calls; a chunk that Dhan
 * or the budget refuses keeps its previous rows. At most `maxSets` lists are kept (the least recently
 * read goes first), so the refresh cost is bounded however many filters are asked for.
 */

export const SNAPSHOT_OPEN_MS = 5_000;
export const SNAPSHOT_CLOSED_MS = 60_000;
export const SNAPSHOT_IDLE_MS = 120_000;
export const SNAPSHOT_MAX_SETS = 6;
/** A row older than this many refresh periods is not handed out by peek() (a stalled refresh must not pin a price). */
const PEEK_PERIODS = 3;

type Timer = { unref?: () => unknown } | number;

export interface SnapshotDeps {
  /** Quotes for one chunk of at most MAX_QUOTE_BATCH instruments (the login's shared batcher). */
  quotes: (list: DhanInstrument[], priority: "interactive" | "background", caller: Caller) => Promise<Map<DhanInstrument, QuoteRow>>;
  now: () => number;
  /** Whether the public feed is still on (the licence switch can flip while the server runs). */
  active: () => boolean;
  openMs?: number;
  closedMs?: number;
  idleMs?: number;
  maxSets?: number;
  /** Tests inject a fake clock's timers. */
  setTimer?: (fn: () => void, ms: number) => Timer;
  clearTimer?: (t: Timer) => void;
}

interface Held {
  insts: DhanInstrument[];
  rows: Map<DhanInstrument, QuoteRow>;
  /** When the rows were last refreshed (a refresh that kept only old rows does not move it). */
  at: number;
  askedAt: number;
  filling: Promise<void> | null;
}

const keyOf = (i: DhanInstrument) => `${i.segment}:${i.securityId}`;
const hashOf = (parts: readonly string[]) => createHash("sha1").update(parts.join(",")).digest("hex");

export class QuoteSnapshots {
  private readonly sets = new Map<string, Held>();
  private timer: Timer | null = null;
  private stopped = false;
  private refreshing = false;
  /** Refreshes the timer has run (tests and logs). */
  ticks = 0;
  private readonly openMs: number;
  private readonly closedMs: number;
  private readonly idleMs: number;
  private readonly maxSets: number;

  constructor(private readonly deps: SnapshotDeps) {
    this.openMs = deps.openMs ?? SNAPSHOT_OPEN_MS;
    this.closedMs = deps.closedMs ?? SNAPSHOT_CLOSED_MS;
    this.idleMs = deps.idleMs ?? SNAPSHOT_IDLE_MS;
    this.maxSets = deps.maxSets ?? SNAPSHOT_MAX_SETS;
  }

  /** Lists being kept fresh (tests). */
  get size() {
    return this.sets.size;
  }

  /** Whether the refresh timer is armed (tests). */
  get running() {
    return this.timer !== null;
  }

  /** Shutdown: the timer stops, the lists are dropped and later reads are refused. */
  stop() {
    this.stopped = true;
    this.disarm();
    this.sets.clear();
  }

  /**
   * The rows of the list `symbols` names, from the shared refresh. The first read of a list resolves
   * its instruments, fills it (once, shared by readers that arrive meanwhile) and starts the timer.
   * Never fetches on behalf of a later read. Throws what the first fill threw.
   */
  async read(symbols: readonly string[], resolve: () => Promise<DhanInstrument[]>, caller: Caller): Promise<{ insts: DhanInstrument[]; quotes: Map<DhanInstrument, QuoteRow> }> {
    if (this.stopped) throw new Error("Dhan quote snapshots are stopped");
    const key = hashOf([String(symbols.length), ...symbols]);
    let held = this.sets.get(key);
    if (!held) {
      const insts = await resolve();
      held = this.sets.get(key);
      if (!held) {
        held = { insts, rows: new Map(), at: 0, askedAt: this.deps.now(), filling: null };
        this.sets.set(key, held);
        this.evict(key);
        const made = held;
        made.filling = this.fill(made, caller).catch((err) => {
          if (this.sets.get(key) === made) this.sets.delete(key);
          throw err;
        });
      }
    }
    held.askedAt = this.deps.now();
    if (held.filling) await held.filling;
    this.arm();
    return { insts: held.insts, quotes: held.rows };
  }

  /** The rows of `insts` that a recent refresh holds (others are left out: ask the quote batcher for those). */
  peek(insts: readonly DhanInstrument[]): Map<DhanInstrument, QuoteRow> {
    const out = new Map<DhanInstrument, QuoteRow>();
    if (this.stopped || !this.sets.size) return out;
    const now = this.deps.now();
    const fresh = new Map<string, QuoteRow>();
    for (const held of this.sets.values()) {
      if (!held.at || now - held.at > PEEK_PERIODS * this.periodOf(held)) continue;
      for (const [inst, row] of held.rows) fresh.set(keyOf(inst), row);
    }
    for (const inst of insts) {
      const row = fresh.get(keyOf(inst));
      if (row) out.set(inst, row);
    }
    return out;
  }

  private evict(keep: string) {
    while (this.sets.size > this.maxSets) {
      let oldest: string | null = null;
      for (const [k, v] of this.sets) if (k !== keep && (oldest === null || v.askedAt < this.sets.get(oldest)!.askedAt)) oldest = k;
      if (oldest === null) return;
      this.sets.delete(oldest);
    }
  }

  private periodOf(held: Held): number {
    const now = this.deps.now();
    const calendars = new Set(held.insts.map((i) => i.calendarId));
    for (const id of calendars) if (isOpen(getCalendar(id), now)) return this.openMs;
    return this.closedMs;
  }

  /** The first fill: every chunk must come back (the caller is waiting and billed for it). */
  private async fill(held: Held, caller: Caller) {
    const rows = new Map<DhanInstrument, QuoteRow>();
    for (let i = 0; i < held.insts.length; i += MAX_QUOTE_BATCH) {
      const got = await this.deps.quotes(held.insts.slice(i, i + MAX_QUOTE_BATCH), "interactive", caller);
      for (const [inst, row] of got) rows.set(inst, row);
    }
    held.rows = rows;
    held.at = this.deps.now();
    held.filling = null;
  }

  /** One timer-driven refresh of every list: system calls at background priority, chunk by chunk. */
  private async refresh() {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      const now = this.deps.now();
      for (const [key, held] of this.sets) if (now - held.askedAt > this.idleMs) this.sets.delete(key);
      for (const held of this.sets.values()) {
        if (this.stopped || !this.deps.active()) break;
        if (held.filling) continue;
        const rows = new Map(held.rows);
        let any = false;
        for (let i = 0; i < held.insts.length && !this.stopped; i += MAX_QUOTE_BATCH) {
          const chunk = held.insts.slice(i, i + MAX_QUOTE_BATCH);
          try {
            const got = await this.deps.quotes(chunk, "background", "system");
            for (const inst of chunk) {
              const row = got.get(inst);
              if (row) rows.set(inst, row);
              else rows.delete(inst);
            }
            any = true;
          } catch {
            // Budget spent or Dhan unreachable: this chunk keeps its previous rows until the next round.
          }
        }
        if (any) {
          held.rows = rows;
          held.at = this.deps.now();
        }
      }
    } finally {
      this.refreshing = false;
    }
  }

  private arm() {
    if (this.timer !== null || this.stopped || !this.sets.size) return;
    let open = false;
    for (const held of this.sets.values()) if (this.periodOf(held) === this.openMs) open = true;
    const set = this.deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const t = set(
      () =>
        outsideScope(() => {
          this.timer = null;
          this.ticks++;
          // The next one is scheduled when this one is done: a slow refresh (paced calls) never overlaps itself.
          void this.refresh().finally(() => {
            if (this.deps.active()) this.arm();
            else this.sets.clear();
          });
        }),
      open ? this.openMs : this.closedMs,
    );
    if (typeof t === "object") t.unref?.();
    this.timer = t;
  }

  private disarm() {
    if (this.timer === null) return;
    (this.deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(this.timer);
    this.timer = null;
  }
}
