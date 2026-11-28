import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { CalendarId } from "../../calendar/calendar.js";
import { UpstreamError } from "../../exchanges/http.js";
import type { AssetClass } from "../../exchanges/types.js";
import type { Segment } from "./packets.js";
import { DHAN_SYMBOL_RE } from "./provider.js";
import { safeMessage } from "./redact.js";
import { istDate } from "./time.js";

/**
 * Dhan's instrument master (the "detailed" scrip CSV, ~236k rows, ~40 MB), cut down to what this
 * server charts: every index, NSE and BSE equities and ETFs, the next three expiries of index and
 * stock futures and of MCX commodity futures. Options and currency pairs are skipped. The file is
 * stream-parsed line by line (RAM stays flat), and the filtered list (~10k rows) is kept on disk
 * under DATA_DIR and refreshed once a day.
 *
 * Symbol scheme (what follows "DHAN:"):
 *   indices        NIFTY, BANKNIFTY, SENSEX, GIFTNIFTY, INDIAVIX, NIFTYMIDCAP150 (spaces dropped;
 *                  a BSE index whose name an NSE one already has gets ".BSE")
 *   NSE equities   RELIANCE, M&M, BAJAJ-AUTO, NIFTYBEES
 *   BSE equities   RELIANCE.BSE
 *   futures        NIFTY-DEC26-FUT, RELIANCE-JAN27-FUT, SENSEX-DEC26-FUT, CRUDEOIL-DEC26-FUT
 *                  (a second expiry in the same month: CRUDEOIL-19DEC26-FUT; a clash across
 *                  exchanges: ".BSE" / ".MCX")
 */

export const MASTER_URL = "https://images.dhan.co/api-data/api-scrip-master-detailed.csv";

export interface DhanInstrument {
  /** Symbol after the DHAN: prefix. */
  symbol: string;
  segment: Segment;
  securityId: string;
  /** Dhan's INSTRUMENT column: INDEX, EQUITY, FUTIDX, FUTSTK, FUTCOM (the history API's `instrument`). */
  instrument: string;
  exchange: "NSE" | "BSE" | "MCX";
  /** Human name ("Reliance Industries", "Nifty 50", "NIFTY DEC FUT"). */
  name: string;
  /** Underlying trading symbol (RELIANCE for RELIANCE-DEC26-FUT). */
  underlying: string;
  assetClass: AssetClass;
  /** Price step in rupees; null when the master gives none. */
  tickSize: number | null;
  lotSize: number;
  /** Futures only: "YYYY-MM-DD". */
  expiry?: string;
  calendarId: CalendarId;
}

/** Futures expiries kept per underlying. */
const MAX_EXPIRIES = 3;
const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** GIFT NIFTY (NSE IX) trades ~06:30-02:45 IST; no calendar here models that session, so 24x7. */
const GIFT_NIFTY_ID = "5024";

/** Splits one CSV line (the master has no quoted fields today, but quotes are honoured). */
export function parseCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(",");
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Upper case, spaces and anything outside A-Z 0-9 & _ - dropped; leading punctuation dropped. */
export const normalizeName = (raw: string) =>
  raw
    .toUpperCase()
    .replace(/[^A-Z0-9&_-]/g, "")
    .replace(/^[^A-Z0-9]+/, "");

interface Row {
  exch: string;
  segment: string;
  securityId: string;
  instrument: string;
  underlying: string;
  symbolName: string;
  displayName: string;
  instrumentType: string;
  series: string;
  lotSize: number;
  expiry: string;
  tickSize: number;
}

type Kind = "nseIndex" | "bseIndex" | "nseEquity" | "bseEquity" | "future";
/** Naming priority: earlier kinds get the plain name when two would clash. */
const ORDER: readonly Kind[] = ["nseIndex", "bseIndex", "nseEquity", "bseEquity", "future"];

const SEGMENT_OF: Record<string, Segment> = { "NSE:E": "NSE_EQ", "BSE:E": "BSE_EQ", "NSE:D": "NSE_FNO", "BSE:D": "BSE_FNO", "MCX:M": "MCX_COMM" };

/**
 * Incremental filter over master rows: feed it every line (header first), then finish(). Keeps only
 * what is served; futures with an expiry before `today` ("YYYY-MM-DD", IST) are dropped.
 */
export class MasterFilter {
  private cols: Map<string, number> | null = null;
  private readonly rows = new Map<Kind, Row[]>(ORDER.map((k) => [k, []]));
  /** Futures by exchange + instrument + underlying, to keep the nearest expiries. */
  private readonly futures = new Map<string, Row[]>();
  seen = 0;

  constructor(private readonly today: string) {}

  add(line: string) {
    const text = line.replace(/\r$/, "");
    if (!text) return;
    const f = parseCsvLine(text);
    if (!this.cols) {
      this.cols = new Map(f.map((name, i) => [name.trim().toUpperCase(), i]));
      for (const need of ["EXCH_ID", "SEGMENT", "SECURITY_ID", "INSTRUMENT", "UNDERLYING_SYMBOL", "SYMBOL_NAME", "DISPLAY_NAME"]) {
        if (!this.cols.has(need)) throw new UpstreamError("Dhan", 502, `Dhan instrument master has no ${need} column`);
      }
      return;
    }
    this.seen++;
    const c = (name: string) => (f[this.cols!.get(name) ?? -1] ?? "").trim();
    const row: Row = {
      exch: c("EXCH_ID"),
      segment: c("SEGMENT"),
      securityId: c("SECURITY_ID"),
      instrument: c("INSTRUMENT"),
      underlying: c("UNDERLYING_SYMBOL"),
      symbolName: c("SYMBOL_NAME"),
      displayName: c("DISPLAY_NAME"),
      instrumentType: c("INSTRUMENT_TYPE"),
      series: c("SERIES"),
      lotSize: Number(c("LOT_SIZE")) || 1,
      expiry: c("SM_EXPIRY_DATE"),
      tickSize: Number(c("TICK_SIZE")) || 0,
    };
    if (!/^\d+$/.test(row.securityId)) return;
    const { exch, segment, instrument } = row;
    if (segment === "I" && instrument === "INDEX") {
      if (exch === "NSE") this.rows.get("nseIndex")!.push(row);
      else if (exch === "BSE") this.rows.get("bseIndex")!.push(row);
      return;
    }
    if (segment === "E" && instrument === "EQUITY") {
      const etf = row.instrumentType === "ETF";
      if (!etf && row.instrumentType !== "ES") return;
      if (exch === "NSE" && (row.series === "EQ" || row.series === "BE")) this.rows.get("nseEquity")!.push(row);
      // BSE groups (A, B, T, X, XT, M, Z...); F and G are debt.
      else if (exch === "BSE" && (etf || (row.series !== "F" && row.series !== "G"))) this.rows.get("bseEquity")!.push(row);
      return;
    }
    const future =
      ((exch === "NSE" || exch === "BSE") && segment === "D" && (instrument === "FUTIDX" || instrument === "FUTSTK")) ||
      (exch === "MCX" && segment === "M" && (instrument === "FUTCOM" || instrument === "FUTIDX"));
    if (!future || !/^\d{4}-\d{2}-\d{2}$/.test(row.expiry) || row.expiry < this.today) return;
    const key = `${exch}|${instrument}|${row.underlying}`;
    const list = this.futures.get(key) ?? [];
    list.push(row);
    // Keep only the nearest few while streaming, so memory stays small.
    if (list.length > MAX_EXPIRIES) list.sort((a, b) => a.expiry.localeCompare(b.expiry)).length = MAX_EXPIRIES;
    this.futures.set(key, list);
  }

  finish(): DhanInstrument[] {
    const futures = this.rows.get("future")!;
    for (const list of this.futures.values()) futures.push(...list.sort((a, b) => a.expiry.localeCompare(b.expiry)));
    const taken = new Set<string>();
    const out: DhanInstrument[] = [];
    const claim = (names: string[]): string | null => {
      for (const n of names) {
        if (n.length <= 30 && DHAN_SYMBOL_RE.test(n) && !taken.has(n)) {
          taken.add(n);
          return n;
        }
      }
      return null;
    };
    for (const kind of ORDER) {
      // Stable, readable precedence inside a kind: NIFTY before NIFTY-like duplicates by id.
      const rows = this.rows.get(kind)!;
      if (kind !== "future") rows.sort((a, b) => Number(a.securityId) - Number(b.securityId));
      for (const r of rows) {
        const base = normalizeName(r.underlying || r.symbolName);
        if (!base) continue;
        let names: string[];
        if (kind === "nseIndex" || kind === "nseEquity") names = [base];
        else if (kind === "bseIndex") names = [base, `${base}.BSE`];
        else if (kind === "bseEquity") names = [`${base}.BSE`];
        else {
          const [y, m, d] = r.expiry.split("-");
          const mon = `${MONTHS[Number(m) - 1]}${y.slice(2)}`;
          const suffix = r.exch === "BSE" ? ".BSE" : r.exch === "MCX" ? ".MCX" : "";
          names = [`${base}-${mon}-FUT`, `${base}-${d}${mon}-FUT`, `${base}-${mon}-FUT${suffix}`, `${base}-${d}${mon}-FUT${suffix}`];
        }
        const symbol = claim(names);
        if (!symbol) continue;
        out.push(toInstrument(r, kind, symbol));
      }
    }
    return out;
  }
}

const nameKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Words that stay lower case inside a company name. */
const LOWER_WORDS = new Set(["of", "and", "the", "for", "in", "&"]);

/** "LUPIN LIMITED" -> "Lupin Limited", "ITC LTD" -> "ITC Ltd", "BIOCON LIMITED." -> "Biocon Limited" (short all-caps words are acronyms). */
export function titleCase(raw: string): string {
  return raw
    .trim()
    .replace(/[.\s]+$/, "")
    .split(/\s+/)
    .map((w, i) => {
      const lower = w.toLowerCase();
      if (i > 0 && LOWER_WORDS.has(lower)) return lower;
      // Initialisms ("S.A.L.") and short all-caps words (ITC, UCO) are acronyms and stay.
      if (/^([A-Z]\.)+[A-Z]?\.?$/.test(w) || (/^[A-Z0-9&.-]{1,3}$/.test(w) && !/^(LTD|INC|PLC|LLC|CO)$/.test(w))) return w;
      return lower.replace(/(^|[-(])([a-z])/g, (_, edge: string, c: string) => edge + c.toUpperCase());
    })
    .join(" ");
}

/** Well-known indices whose master names are only their ticker ("SENSEX", "FINNIFTY"). */
const INDEX_NAMES: Readonly<Record<string, string>> = { SENSEX: "S&P BSE Sensex", FINNIFTY: "Nifty Financial Services" };

/**
 * The human name of an instrument. The master's DISPLAY_NAME is usually one ("Reliance Industries"),
 * but for some it is only the ticker in another case ("Sensex", "Finnifty", "ITC", "Lupin"), which
 * tells a reader nothing and was hidden by the lists. Then the SYMBOL_NAME is used when it says more
 * ("ITC LTD" -> "ITC Ltd"), else a short curated name for the few well-known indices, else whatever
 * the master has.
 */
export function nameOf(r: { displayName: string; symbolName: string; underlying: string }, symbol: string, index: boolean): string {
  const own = new Set([nameKey(symbol), nameKey(r.underlying)].filter(Boolean));
  const says = (n: string) => !!n && !own.has(nameKey(n));
  if (says(r.displayName)) return r.displayName;
  if (says(r.symbolName)) return titleCase(r.symbolName);
  const curated = index ? INDEX_NAMES[nameKey(r.underlying || symbol)] : undefined;
  return curated ?? (r.displayName || r.symbolName || symbol);
}

function toInstrument(r: Row, kind: Kind, symbol: string): DhanInstrument {
  const index = kind === "nseIndex" || kind === "bseIndex";
  const segment: Segment = index ? "IDX_I" : SEGMENT_OF[`${r.exch}:${r.segment}`];
  const assetClass: AssetClass = index
    ? "index"
    : kind === "future"
      ? r.exch === "MCX" && r.instrument === "FUTCOM"
        ? "commodity"
        : r.instrument === "FUTSTK"
          ? "stock"
          : "index"
      : r.instrumentType === "ETF"
        ? "etf"
        : "stock";
  // Index ticks are in rupees; everything else is quoted in paise (RELIANCE 10 = Rs 0.10).
  const tick = index ? r.tickSize : r.tickSize / 100;
  const calendarId: CalendarId =
    r.exch === "MCX" || r.securityId === GIFT_NIFTY_ID ? "24x7" : r.exch === "BSE" ? "XBOM" : "XNSE";
  return {
    symbol,
    segment,
    securityId: r.securityId,
    instrument: r.instrument,
    exchange: r.exch as DhanInstrument["exchange"],
    name: nameOf(r, symbol, index),
    underlying: normalizeName(r.underlying || r.symbolName),
    assetClass,
    tickSize: tick > 0 ? Math.round(tick * 1e6) / 1e6 : null,
    lotSize: r.lotSize,
    ...(kind === "future" ? { expiry: r.expiry } : {}),
    calendarId,
  };
}

/** Feeds a byte or text stream to `onLine` one line at a time. */
export async function eachLine(stream: AsyncIterable<Uint8Array | string>, onLine: (line: string) => void): Promise<void> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of stream) {
    rest += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
    let nl = rest.indexOf("\n");
    while (nl >= 0) {
      onLine(rest.slice(0, nl));
      rest = rest.slice(nl + 1);
      nl = rest.indexOf("\n");
    }
  }
  rest += decoder.decode();
  if (rest) onLine(rest);
}

/** Filters a whole master stream. */
export async function filterMaster(stream: AsyncIterable<Uint8Array | string>, today: string): Promise<DhanInstrument[]> {
  const filter = new MasterFilter(today);
  await eachLine(stream, (l) => filter.add(l));
  if (filter.seen === 0) throw new UpstreamError("Dhan", 502, "Dhan instrument master is empty");
  return filter.finish();
}

export type MasterFetch = (url: string, init?: { signal?: AbortSignal }) => Promise<Response>;

export interface InstrumentStoreOptions {
  fetch?: MasterFetch;
  /** Where the filtered list is cached; null = memory only (tests). */
  dataDir?: string | null;
  url?: string;
  now?: () => number;
}

interface CacheFile {
  version: 2;
  /** IST date the list was built on (expired futures are dropped against it). */
  builtFor: string;
  fetchedAt: number;
  instruments: DhanInstrument[];
}

const CACHE_FILE = "dhan-instruments.json";
/** Dhan republishes the master each morning; a list built before this IST time of day counts as yesterday's. */
const REFRESH_AFTER_IST_MIN = 8 * 60;
const RETRY_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 120_000;

/**
 * The served instrument list: loaded from the disk cache when it is today's, otherwise downloaded
 * (a stale cache keeps serving while the new list downloads in the background).
 */
export class DhanInstruments {
  private list: DhanInstrument[] | null = null;
  private bySymbol = new Map<string, DhanInstrument>();
  private bySecurity = new Map<string, DhanInstrument>();
  private builtFor = "";
  /** IST date expired futures were last dropped for. */
  private filteredFor = "";
  private loading: Promise<void> | null = null;
  private failedAt = 0;
  private triedDisk = false;
  private readonly now: () => number;

  constructor(private readonly opts: InstrumentStoreOptions = {}) {
    this.now = opts.now ?? Date.now;
  }

  /** The IST date whose list is current: before 08:00 IST it is still yesterday's. */
  private currentDay(): string {
    const now = this.now();
    const minutes = Math.floor(((now + 5.5 * 3600_000) % 86_400_000) / 60_000);
    return istDate(minutes < REFRESH_AFTER_IST_MIN ? now - 86_400_000 : now);
  }

  private use(list: DhanInstrument[], builtFor: string) {
    const today = istDate(this.now());
    this.filteredFor = today;
    this.list = list.filter((i) => !i.expiry || i.expiry >= today);
    this.bySymbol = new Map(this.list.map((i) => [i.symbol, i]));
    this.bySecurity = new Map(this.list.map((i) => [`${i.segment}:${i.securityId}`, i]));
    this.builtFor = builtFor;
  }

  private file() {
    return this.opts.dataDir ? path.join(this.opts.dataDir, CACHE_FILE) : null;
  }

  private readDisk() {
    this.triedDisk = true;
    const file = this.file();
    if (!file) return;
    try {
      const data = JSON.parse(readFileSync(file, "utf8")) as CacheFile;
      if (data.version === 2 && Array.isArray(data.instruments) && data.instruments.length) this.use(data.instruments, data.builtFor);
    } catch {
      // No cache yet, or unreadable: download.
    }
  }

  private writeDisk(list: DhanInstrument[], builtFor: string) {
    const file = this.file();
    if (!file) return;
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      writeFileSync(tmp, JSON.stringify({ version: 2, builtFor, fetchedAt: this.now(), instruments: list } satisfies CacheFile));
      renameSync(tmp, file);
    } catch (err) {
      console.warn("[dhan] could not cache the instrument list:", safeMessage(err));
    }
  }

  private download(): Promise<void> {
    this.loading ??= (async () => {
      const day = this.currentDay();
      const doFetch = this.opts.fetch ?? (globalThis.fetch as MasterFetch);
      try {
        let res: Response;
        try {
          res = await doFetch(this.opts.url ?? MASTER_URL, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
        } catch {
          throw new UpstreamError("Dhan", 504, "Dhan's instrument list is unreachable");
        }
        if (!res.ok || !res.body) throw new UpstreamError("Dhan", 502, `Dhan's instrument list answered HTTP ${res.status}`);
        const list = await filterMaster(res.body as unknown as AsyncIterable<Uint8Array>, istDate(this.now()));
        this.use(list, day);
        this.writeDisk(list, day);
        console.log(`[dhan] instrument list: ${list.length} instruments`);
      } catch (err) {
        this.failedAt = this.now();
        throw err instanceof UpstreamError ? err : new UpstreamError("Dhan", 502, `Dhan's instrument list could not be read: ${safeMessage(err)}`);
      } finally {
        this.loading = null;
      }
    })();
    return this.loading;
  }

  /** Every served instrument (loads or refreshes as needed). */
  async all(): Promise<DhanInstrument[]> {
    if (!this.list && !this.triedDisk) this.readDisk();
    const stale = this.builtFor !== this.currentDay();
    if (this.list) {
      if (stale && !this.loading && this.now() - this.failedAt > RETRY_MS) this.download().catch((err) => console.warn("[dhan]", safeMessage(err)));
      if (istDate(this.now()) !== this.filteredFor) this.use(this.list, this.builtFor);
      return this.list;
    }
    if (!this.loading && this.now() - this.failedAt < RETRY_MS) throw new UpstreamError("Dhan", 502, "Dhan's instrument list is unavailable; try again in a minute");
    await this.download();
    return this.list!;
  }

  async get(symbol: string): Promise<DhanInstrument | undefined> {
    await this.all();
    return this.bySymbol.get(symbol);
  }

  /** The loaded instrument with this symbol (no loading). */
  peekSymbol(symbol: string): DhanInstrument | undefined {
    return this.bySymbol.get(symbol);
  }

  /** The loaded instrument with this segment and security id (no loading). */
  peek(segment: Segment, securityId: string): DhanInstrument | undefined {
    return this.bySecurity.get(`${segment}:${securityId}`);
  }

  /** Test helper: serve this list as today's. */
  set(list: DhanInstrument[]) {
    this.triedDisk = true;
    this.use(list, this.currentDay());
  }
}
