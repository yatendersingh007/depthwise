import { getCalendar, isOpen } from "../../calendar/calendar.js";
import { lastSessionDate, previousClose } from "./history.js";
import type { DhanInstrument } from "./instruments.js";
import type { PrevCloseFiller, QuoteBatcher } from "./quotes.js";
import type { DhanSession } from "./session.js";

/**
 * Keeps the previous closes of the whole listed universe ready, so a market list's day-change column
 * (and Gainers / Losers, change sorting) is right at once instead of filling one history call per
 * second. Poked by every ticker request, it starts what is due in the background and never makes a
 * request wait for it.
 *
 * Two jobs, cheapest first (their results are kept across restarts by the PrevCloseStore):
 *   1. Sweep (market open): quote the whole universe, a handful of calls at Dhan's one-per-second
 *      quote pace. While a session is open every quote carries the previous close (history.ts
 *      prevCloseFromQuote), so this stores the close for every instrument that has traded, for free
 *      (no history call). It repeats every few minutes until almost everything is covered.
 *   2. Backfill: for NSE instruments still without a close for the latest session (the server was
 *      down while the market was open, or a first run), queue the history read that gives it. It
 *      goes through the PrevCloseFiller: one call per gap, spent from the background share of the
 *      data budget (charts always come first), and each result is stored, so it happens once per
 *      session per instrument, not once per restart.
 *
 * The key is the IST trading date (history.ts lastSessionDate): after the close it is still the
 * session just ended, so the change stays "that day against the day before" until the next session
 * opens, then the next date starts empty and the sweep fills it within seconds.
 */

export const SWEEP_CHUNK = 1000;
/** Between sweeps of one session while coverage is below SWEEP_ENOUGH. */
export const SWEEP_EVERY_MS = 5 * 60_000;
export const SWEEP_ENOUGH = 0.98;
export const SWEEP_MAX_PER_DAY = 6;

/** The cash instruments of NSE and BSE: stocks, ETFs and indices (no futures, options or commodities). */
const isCash = (i: DhanInstrument) => (i.calendarId === "XNSE" || i.calendarId === "XBOM") && !i.expiry && i.assetClass !== "commodity";
/** Instruments backfilled from history: NSE cash only (BSE rows are read on demand, as before). */
const isBackfilled = (i: DhanInstrument) => isCash(i) && i.calendarId === "XNSE" && i.exchange === "NSE";

const key = (i: DhanInstrument) => `${i.segment}:${i.securityId}`;
const NSE = { calendarId: "XNSE" } as DhanInstrument;

export class PrevCloseKeeper {
  private stopped = false;
  private sweepDate = "";
  private sweepAt = 0;
  private sweepTries = 0;
  private sweeping = false;
  private backfillDate = "";
  private backfilling = false;
  /** Quote calls and history reads this keeper has asked for (tests and logs). */
  stats = { sweeps: 0, quoteCalls: 0, queued: 0 };

  constructor(
    private readonly session: DhanSession,
    private readonly batcher: QuoteBatcher,
    private readonly filler: PrevCloseFiller,
    private readonly universe: () => Promise<DhanInstrument[]>,
  ) {}

  /** Starts whatever is due. Returns at once; failures are swallowed (the rows fall back to history reads). */
  poke(now: number = this.session.now()): void {
    if (this.stopped || !this.session.prevStore) return;
    const date = lastSessionDate(NSE, now);
    const open = isOpen(getCalendar("XNSE"), now);
    if (this.sweeping) return;
    if (open && this.sweepDue(date, now)) void this.sweep(date, now).catch(() => {});
    else if (!this.backfilling && this.backfillDate !== date) void this.backfill(date).catch(() => {});
  }

  /** Shutdown: nothing new starts and a sweep or backfill in progress ends at its next step. */
  stop(): void {
    this.stopped = true;
  }

  private sweepDue(date: string, now: number): boolean {
    if (this.sweepDate !== date) return true;
    return this.sweepTries < SWEEP_MAX_PER_DAY && now - this.sweepAt >= SWEEP_EVERY_MS && this.coverage(date, null) < SWEEP_ENOUGH;
  }

  /** Share of the NSE cash universe that has a stored close for `date` (list given, else the last loaded one). */
  private lastList: DhanInstrument[] = [];
  private coverage(date: string, list: DhanInstrument[] | null): number {
    const nse = (list ?? this.lastList).filter(isBackfilled);
    if (!nse.length) return 0;
    const store = this.session.prevStore!;
    let n = 0;
    for (const i of nse) if (store.get(this.session.fingerprint, key(i), date) !== undefined) n++;
    return n / nse.length;
  }

  private async sweep(date: string, now: number) {
    this.sweeping = true;
    try {
      if (this.sweepDate !== date) {
        this.sweepDate = date;
        this.sweepTries = 0;
      }
      this.sweepTries++;
      this.sweepAt = now;
      this.stats.sweeps++;
      const list = (this.lastList = await this.universe());
      const cash = list.filter(isCash);
      // NSE first: it is what the lists browse; the batcher spaces the calls at Dhan's quote pace.
      cash.sort((a, b) => Number(b.calendarId === "XNSE") - Number(a.calendarId === "XNSE"));
      for (let i = 0; i < cash.length && !this.stopped; i += SWEEP_CHUNK) {
        this.stats.quoteCalls++;
        await this.batcher.get(cash.slice(i, i + SWEEP_CHUNK), "background");
      }
    } finally {
      this.sweeping = false;
      // What the sweep left uncovered (instruments that have not traded today) is read from history.
      this.backfillDate = "";
    }
  }

  private async backfill(date: string) {
    this.backfilling = true;
    try {
      this.backfillDate = date;
      const list = (this.lastList = await this.universe());
      const store = this.session.prevStore!;
      for (const inst of list) {
        if (this.stopped) break;
        if (!isBackfilled(inst) || store.get(this.session.fingerprint, key(inst), date) !== undefined) continue;
        this.stats.queued++;
        this.filler.want(`${key(inst)}|${date}`, () => previousClose(this.session, inst, date, this.session.now(), "background"));
      }
    } finally {
      this.backfilling = false;
    }
  }
}
