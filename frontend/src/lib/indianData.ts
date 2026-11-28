import { ApiError } from "./api";
import { isChartsOnly, parseSymbol } from "./markets";

/**
 * Indian market data (provider "dhan", prefix DHAN:). Dhan licenses its data to the account holder,
 * so the server serves it only through its own login: to the owner emails (DHAN_OWNER_EMAILS), or to
 * everyone once a vendor licence turns the public feed on. Users cannot connect accounts of their
 * own, so a refusal is never something the visitor can fix here except, perhaps, by signing in.
 *
 * Pure helpers (tested in indianData.test.ts); the status store and hooks are in hooks/useIndiaData.
 */

/** Why the server refused a DHAN symbol (REST error body `code`, or a socket error frame's). */
export type IndiaAccess = "auth_required" | "broker_not_connected" | "broker_token_expired";

const ACCESS_CODES: readonly IndiaAccess[] = ["auth_required", "broker_not_connected", "broker_token_expired"];
const isAccess = (v: unknown): v is IndiaAccess => typeof v === "string" && (ACCESS_CODES as readonly string[]).includes(v);

/** The quiet message every refused Indian chart, row or quote shows. No connect wording: there is nothing to connect. */
export const INDIA_UNAVAILABLE = "Indian market data isn't available right now";

/** Whether a market id is on the Indian (Dhan) venue. */
export const isIndianSymbol = (id: string): boolean => !!id && parseSymbol(id).exchange === "dhan";

/** The access refusal behind a failed REST call (401 auth_required, 403 broker_*), or null for any other failure. */
export function accessOfError(err: unknown): IndiaAccess | null {
  if (!(err instanceof ApiError) || (err.status !== 401 && err.status !== 403)) return null;
  const code = (err.body as { code?: unknown } | undefined)?.code;
  return isAccess(code) ? code : null;
}

/**
 * The access refusal a socket frame carries for `symbol`, or null:
 *   - `{type:"error", code: auth_required | broker_*}`
 *   - `{type:"error", code:"subscription_failed"}` for a DHAN symbol (the hub's "Sign in to use..." when signed out)
 *   - `{type:"upstream", exchange:"dhan", ok:false, blocked:true}` (the server stopped that feed)
 */
export function accessOfFrame(msg: unknown, symbol: string): IndiaAccess | null {
  if (typeof msg !== "object" || msg === null) return null;
  const m = msg as Record<string, unknown>;
  if (m.type === "error") {
    if (isAccess(m.code)) return m.code;
    if (m.code === "subscription_failed" && isIndianSymbol(symbol)) return /sign in/i.test(String(m.error ?? "")) ? "auth_required" : "broker_not_connected";
    return null;
  }
  if (m.type === "upstream" && m.exchange === "dhan" && m.ok === false && m.blocked === true) return "broker_not_connected";
  return null;
}

/** What the not-available state offers: a Sign in button only to a signed-out visitor (the owner may simply be signed out). */
export function unavailableView(signedIn: boolean): { text: string; signIn: boolean } {
  return { text: INDIA_UNAVAILABLE, signIn: !signedIn };
}

/**
 * Symbols of a ticker batch the server silently left out: per-user (charts-only) markets missing
 * from a successful answer were refused (`X-Broker-Refused`); other venues' gaps are not ours to label.
 */
export function refusedInBatch(asked: readonly string[], answered: readonly { symbol: string }[]): string[] {
  const got = new Set(answered.map((t) => t.symbol));
  return asked.filter((s) => isChartsOnly(s) && !got.has(s));
}

/** The Indian markets a connected viewer sees in the watchlist's "India" group. */
export const INDIA_DEFAULTS = ["DHAN:NIFTY", "DHAN:BANKNIFTY", "DHAN:SENSEX", "DHAN:GIFTNIFTY", "DHAN:INDIAVIX", "DHAN:RELIANCE"] as const;

/** GET /api/brokers/dhan/status (read-only; the server's own login). */
export interface IndiaStatus {
  connected: boolean;
  mode: "owner" | "public" | null;
  dataPlan: string | null;
  dataValidity: string | null;
  publicFeed: boolean;
  /** Last problem with the server's Dhan login; sent to the owner only (the text is never shown as is). */
  error: string | null;
  errorCode: string | null;
  tokenValidity: string | null;
}

export const NO_INDIA: IndiaStatus = {
  connected: false,
  mode: null,
  dataPlan: null,
  dataValidity: null,
  publicFeed: false,
  error: null,
  errorCode: null,
  tokenValidity: null,
};

/** A status body read defensively (an older server may send more modes or fields). */
export function parseIndiaStatus(body: unknown): IndiaStatus {
  if (typeof body !== "object" || body === null) return NO_INDIA;
  const b = body as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" && v ? v : null);
  return {
    connected: b.connected === true,
    mode: b.mode === "owner" || b.mode === "public" ? b.mode : null,
    dataPlan: str(b.dataPlan),
    dataValidity: str(b.dataValidity),
    publicFeed: b.publicFeed === true,
    error: str(b.error),
    errorCode: str(b.errorCode),
    tokenValidity: str(b.tokenValidity),
  };
}

// ---- Data plan notice (owner only) ----------------------------------------------------------

const IST_OFFSET_MS = 5.5 * 3600_000;
const DAY_MS = 86_400_000;
/** Mirrors PLAN_SOON_DAYS in backend/src/brokers/dhan/plan.ts. */
const PLAN_SOON_DAYS = 7;

/**
 * Epoch ms of an IST wall-clock time as Dhan sends it ("2027-06-30 00:00:00.0", "30/06/2027 09:00"),
 * or a date alone ("2027-06-30", read as 00:00 IST). NaN when unreadable. Mirrors parseIstLocal in
 * backend/src/brokers/dhan/time.ts (UTC+05:30, no daylight saving).
 */
function parseIstLocal(raw: string | null): number {
  const s = (raw ?? "").trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?$/.exec(s);
  if (m) {
    const [, y, mo, d, h = "0", mi = "0", sec = "0", frac = "0"] = m;
    return Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec, Math.round(Number(`0.${frac}`) * 1000)) - IST_OFFSET_MS;
  }
  m = /^(\d{2})\/(\d{2})\/(\d{4})(?: (\d{2}):(\d{2}))?$/.exec(s);
  if (m) {
    const [, d, mo, y, h = "0", mi = "0"] = m;
    return Date.UTC(+y, +mo - 1, +d, +h, +mi) - IST_OFFSET_MS;
  }
  return NaN;
}

/**
 * A notice for the owner when the Data API plan ends within 7 days (same thresholds as planState in
 * backend/src/brokers/dhan/plan.ts), has ended, or the server's Dhan login reports a problem. The
 * text is fixed: the server's error text can hold internals and is never shown. Everyone else gets null.
 */
export function indiaNotice(s: IndiaStatus, nowMs: number): { title: string; body: string } | null {
  if (s.mode !== "owner") return null;
  const end = parseIstLocal(s.dataValidity);
  if (!Number.isNaN(end)) {
    if (nowMs >= end) return { title: "Dhan data plan ended", body: "Your Dhan data plan has ended. Renew it to bring back Indian market data." };
    const days = Math.ceil((end - nowMs) / DAY_MS);
    if (days <= PLAN_SOON_DAYS) {
      return { title: "Dhan data plan ends soon", body: `Your Dhan data plan ends in ${days} ${days === 1 ? "day" : "days"}. Renew it to keep Indian market data live.` };
    }
  }
  if (s.error) return { title: "Indian market data", body: "Indian market data may be interrupted. Check the Dhan login on the server." };
  return null;
}

// ---- Search rows ----------------------------------------------------------------------------

/** One /api/symbols?exchange=dhan&q= row as the search shows it. */
export interface IndiaSearchRow {
  symbol: string;
  name: string;
  /** Listing exchange: NSE, BSE, MCX or NSE IX (GIFT NIFTY). */
  listing: string;
  /** Type badge: Index, Stock, ETF, Commodity, Future. */
  kind: string;
}

const KIND: Record<string, string> = { index: "Index", stock: "Stock", etf: "ETF", commodity: "Commodity" };

/**
 * The listing exchange of a Dhan instrument from its search row: the native segment
 * ("NSE_EQ:2885", "BSE_EQ:500325", "MCX_COMM:…"; indices are "IDX_I:…") and, for indices, the
 * calendar (XBOM is BSE) or the ".BSE" suffix. GIFT NIFTY trades on NSE IX.
 */
export function listingOf(row: { symbol: string; native?: string; calendarId?: string }): string {
  const sym = parseSymbol(row.symbol).symbol;
  if (sym === "GIFTNIFTY") return "NSE IX";
  const seg = (row.native ?? "").split(":")[0];
  if (seg.startsWith("MCX")) return "MCX";
  if (seg.startsWith("BSE") || sym.endsWith(".BSE") || row.calendarId === "XBOM") return "BSE";
  return "NSE";
}

export function searchRowOf(row: { symbol: string; name?: string; native?: string; calendarId?: string; assetClass?: string }): IndiaSearchRow {
  const sym = parseSymbol(row.symbol).symbol;
  return {
    symbol: row.symbol,
    name: row.name || sym,
    listing: listingOf(row),
    kind: /-FUT(?:\.[A-Z]+)?$/.test(sym) ? "Future" : (KIND[row.assetClass ?? ""] ?? "Stock"),
  };
}

/** Shown before typing in the India tab (no request needed). */
export const INDIA_POPULAR: readonly IndiaSearchRow[] = [
  { symbol: "DHAN:NIFTY", name: "Nifty 50", listing: "NSE", kind: "Index" },
  { symbol: "DHAN:BANKNIFTY", name: "Nifty Bank", listing: "NSE", kind: "Index" },
  { symbol: "DHAN:SENSEX", name: "S&P BSE Sensex", listing: "BSE", kind: "Index" },
  { symbol: "DHAN:GIFTNIFTY", name: "GIFT Nifty", listing: "NSE IX", kind: "Index" },
  { symbol: "DHAN:INDIAVIX", name: "India VIX", listing: "NSE", kind: "Index" },
  { symbol: "DHAN:RELIANCE", name: "Reliance Industries", listing: "NSE", kind: "Stock" },
];

/** India-tab type filters (server `assetClass`). */
export const INDIA_FILTERS = [
  { id: "", label: "All" },
  { id: "index", label: "Indices" },
  { id: "stock", label: "Stocks" },
  { id: "etf", label: "ETFs" },
  { id: "commodity", label: "Commodities" },
] as const;
