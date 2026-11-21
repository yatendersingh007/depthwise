import { useSyncExternalStore } from "react";
import { fetchKlines } from "@/lib/api";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { formatTime } from "@/lib/format";
import * as paper from "@/lib/paper";
import { loadJson, saveJson } from "@/lib/storage";
import { INTERVAL_SECONDS, type Candle, type Interval } from "@/lib/types";
import { barAtOrBefore, barCloseTime } from "../chart/time";
import { REPLAY_BALANCE, SPEEDS, downsample, mergeCandles, replayStats, runBar, type EquityPoint, type ReplayStats, type Speed } from "./engine";

/**
 * One Rewind session at a time, bound to a chart cell. The store owns the
 * replayed candles and a separate paper account; the chart plugin only renders
 * what is here. Not persisted, except the speed and past results.
 */
export type ReplayPhase = "selecting" | "loading" | "active" | "error";

export interface ReplaySession {
  phase: ReplayPhase;
  cell: number;
  symbol: string;
  interval: Interval;
  /** Loaded window of candles, oldest first. */
  bars: Candle[];
  /** Index of the newest bar on screen. */
  cursor: number;
  /** Stepping back stops here (the bar the replay started from). */
  startIndex: number;
  /** Newest bar the paper account has seen; trading needs cursor === processed. */
  processed: number;
  playing: boolean;
  /** No more history after the loaded window (the replay reached the present). */
  complete: boolean;
  loadingMore: boolean;
  error: string | null;
  account: paper.PaperAccount;
  equity: EquityPoint[];
  /** Open time of the start bar, and its close (buy & hold reference). */
  startTime: number;
  startPrice: number;
}

export interface ReplayResult {
  id: string;
  symbol: string;
  interval: Interval;
  /** Replayed period, unix seconds. */
  from: number;
  to: number;
  stats: ReplayStats;
  /** Equity curve, downsampled for the summary chart. */
  curve: number[];
  endedAt: number;
}

interface Prefs {
  speed: Speed;
  results: ReplayResult[];
}

export const REPLAY_KEY = "tradeview:replay";
const MAX_RESULTS = 20;
/** Bars of context before the start bar (indicators need warm-up). */
const CONTEXT_BARS = 1000;
const PAGE = 1000;
/** Fetch the next page when fewer bars than this are left ahead. */
const AHEAD = 200;
const CURVE_POINTS = 120;

let session: ReplaySession | null = null;
let prefs: Prefs | null = null;
let timer: number | null = null;
let ctrl: AbortController | null = null;
let notify: (e: paper.PaperEvent) => void = () => {};
const listeners = new Set<() => void>();

const emit = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export const getReplay = () => session;
export const subscribeReplay = subscribe;
export const useReplay = () => useSyncExternalStore(subscribe, getReplay, () => null);

let remoteOff: (() => void) | null = null;

function getPrefs(): Prefs {
  if (prefs) return prefs;
  // Drop the cache when cloud sync replaces it, so setPrefs never saves stale results over the pulled ones.
  if (typeof window !== "undefined")
    remoteOff ??= onRemoteStateApplied((keys) => {
      if (!keys.includes(REPLAY_KEY)) return;
      prefs = null;
      emit();
    });
  const raw = loadJson<Partial<Prefs>>(REPLAY_KEY, {});
  prefs = {
    speed: SPEEDS.includes(raw.speed as Speed) ? (raw.speed as Speed) : 1,
    results: Array.isArray(raw.results) ? raw.results.filter((r) => r && typeof r.id === "string" && r.stats).slice(0, MAX_RESULTS) : [],
  };
  return prefs;
}

export const usePrefs = () => useSyncExternalStore(subscribe, getPrefs, () => null);

function setPrefs(patch: Partial<Prefs>) {
  prefs = { ...getPrefs(), ...patch };
  saveJson(REPLAY_KEY, prefs);
  emit();
}

function set(patch: Partial<ReplaySession> | null) {
  session = patch && session ? { ...session, ...patch } : null;
  emit();
}

/** Where toasts for replay fills go (set by the UI). */
export function setReplayNotifier(fn: (e: paper.PaperEvent) => void) {
  notify = fn;
}

const stopTimer = () => {
  if (timer != null) window.clearInterval(timer);
  timer = null;
};

const startTimer = () => {
  stopTimer();
  timer = window.setInterval(() => step(1), 1000 / getPrefs().speed);
};

/** Only fully closed bars: the forming one would leak the live price into the replay. */
const closedBars = (list: readonly Candle[], interval: Interval) => {
  const now = Date.now() / 1000;
  return list.filter((c) => barCloseTime(c.time, interval) <= now);
};

/** Waits for a cell to be picked; click a bar (or choose a date) next. */
export function armReplay(cell: number, symbol: string, interval: Interval) {
  ctrl?.abort();
  stopTimer();
  session = {
    phase: "selecting",
    cell,
    symbol,
    interval,
    bars: [],
    cursor: -1,
    startIndex: 0,
    processed: -1,
    playing: false,
    complete: false,
    loadingMore: false,
    error: null,
    account: paper.newAccount(REPLAY_BALANCE),
    equity: [],
    startTime: 0,
    startPrice: 0,
  };
  emit();
}

/** Loads the window around `time` (unix seconds) and starts paused on the bar open at that time. */
export async function startReplayAt(time: number) {
  const s = session;
  if (!s || (s.phase !== "selecting" && s.phase !== "error")) return;
  ctrl?.abort();
  const c = (ctrl = new AbortController());
  set({ phase: "loading", error: null });
  try {
    const { symbol, interval } = s;
    const [past, ahead] = await Promise.all([
      fetchKlines(symbol, interval, { endTime: time, limit: CONTEXT_BARS, signal: c.signal }),
      fetchKlines(symbol, interval, { startTime: time + 1, limit: PAGE, signal: c.signal }),
    ]);
    if (c.signal.aborted || !session) return;
    const bars = closedBars(mergeCandles(past, ahead), interval);
    const cursor = barAtOrBefore(bars, time);
    if (cursor < 0) throw new Error("No history at that date. Pick a later bar.");
    if (cursor >= bars.length - 1) throw new Error("That is the latest closed bar. Pick an earlier one to replay from.");
    set({
      phase: "active",
      bars,
      cursor,
      startIndex: cursor,
      processed: cursor,
      complete: ahead.length < PAGE,
      startTime: bars[cursor].time,
      startPrice: bars[cursor].close,
      equity: [{ time: bars[cursor].time, equity: REPLAY_BALANCE }],
    });
  } catch (err) {
    if (c.signal.aborted) return;
    set({ phase: "error", error: err instanceof Error ? err.message : String(err) });
  }
}

/** Starts `n` bars before now on the session's timeframe. */
export function startReplayBarsBack(n: number) {
  if (!session) return;
  return startReplayAt(Math.floor(Date.now() / 1000) - n * INTERVAL_SECONDS[session.interval]);
}

async function loadMore() {
  const s = session;
  if (!s || s.complete || s.loadingMore || s.phase !== "active") return;
  const c = ctrl;
  set({ loadingMore: true });
  try {
    const last = s.bars[s.bars.length - 1];
    const next = await fetchKlines(s.symbol, s.interval, { startTime: last.time + 1, limit: PAGE, signal: c?.signal });
    if (!session || session.symbol !== s.symbol || session.interval !== s.interval) return;
    set({ bars: closedBars(mergeCandles(session.bars, next), s.interval), complete: next.length < PAGE, loadingMore: false });
  } catch {
    if (session) set({ loadingMore: false }); // retried on the next step
  }
}

/** One bar forward (new bars go through the paper account) or back (view only). */
export function step(dir: 1 | -1) {
  const s = session;
  if (!s || s.phase !== "active") return;
  if (dir < 0) {
    if (s.cursor > s.startIndex) set({ cursor: s.cursor - 1 });
    return;
  }
  if (s.cursor >= s.bars.length - 1) {
    if (s.complete) {
      stopTimer();
      set({ playing: false });
    } else void loadMore();
    return;
  }
  const cursor = s.cursor + 1;
  let { account, equity, processed } = s;
  if (cursor > processed) {
    const bar = s.bars[cursor];
    const r = runBar(account, s.symbol, bar);
    account = r.account;
    r.events.forEach((e) => notify(e));
    processed = cursor;
    equity = [...equity, { time: bar.time, equity: paper.summarize(account, { [s.symbol]: bar.close }).equity }];
  }
  set({ cursor, account, equity, processed });
  if (s.bars.length - cursor < AHEAD) void loadMore();
}

export function play() {
  const s = session;
  if (!s || s.phase !== "active" || s.playing) return;
  if (s.complete && s.cursor >= s.bars.length - 1) return;
  set({ playing: true });
  startTimer();
}

export function pause() {
  stopTimer();
  if (session?.playing) set({ playing: false });
}

export function setSpeed(speed: Speed) {
  setPrefs({ speed });
  if (session?.playing) startTimer();
}

/**
 * The replayed cell switched timeframe: reload the window on the new one,
 * keeping the replay clock (the close of the bar on screen) and the account.
 */
export async function changeInterval(interval: Interval) {
  const s = session;
  if (!s || s.interval === interval) return;
  if (s.phase !== "active") {
    set({ interval });
    return;
  }
  pause();
  ctrl?.abort();
  const c = (ctrl = new AbortController());
  const clock = barCloseTime(s.bars[s.cursor].time, s.interval);
  set({ phase: "loading", interval });
  try {
    const past = await fetchKlines(s.symbol, interval, { endTime: clock - 1, limit: CONTEXT_BARS, signal: c.signal });
    const shown = past.filter((b) => barCloseTime(b.time, interval) <= clock);
    if (shown.length === 0) throw new Error("No history on this timeframe at the replay date");
    const ahead = await fetchKlines(s.symbol, interval, { startTime: shown[shown.length - 1].time + 1, limit: PAGE, signal: c.signal });
    if (c.signal.aborted || !session) return;
    const bars = closedBars(mergeCandles(shown, ahead), interval);
    const cursor = shown.length - 1;
    set({
      phase: "active",
      bars,
      cursor,
      processed: cursor,
      startIndex: Math.min(cursor, Math.max(0, barAtOrBefore(bars, s.startTime))),
      complete: ahead.length < PAGE,
    });
  } catch (err) {
    if (c.signal.aborted) return;
    set({ phase: "error", error: err instanceof Error ? err.message : String(err) });
  }
}

/** Ends the session; returns its result when it replayed any bars (also kept in the history). */
export function endReplay(): ReplayResult | null {
  const s = session;
  ctrl?.abort();
  stopTimer();
  session = null;
  emit();
  if (!s || s.bars.length === 0 || s.equity.length <= 1) return null;
  const last = s.bars[s.processed];
  const result: ReplayResult = {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    symbol: s.symbol,
    interval: s.interval,
    from: s.startTime,
    to: last.time,
    stats: replayStats(s.account, s.equity, s.startPrice, last.close, s.equity.length - 1),
    curve: downsample(s.equity.map((p) => p.equity), CURVE_POINTS),
    endedAt: Date.now(),
  };
  setPrefs({ results: [result, ...getPrefs().results].slice(0, MAX_RESULTS) });
  return result;
}

export function clearResults() {
  setPrefs({ results: [] });
}

// --- Replay paper trading ------------------------------------------------------------

/** Why trading is unavailable right now, or null. */
export function tradeBlocker(s: ReplaySession | null): string | null {
  if (!s || s.phase !== "active") return "Start a rewind to trade on replayed prices";
  if (s.cursor !== s.processed) return "Step forward to the newest replayed bar to trade";
  return null;
}

function runTrade(fn: (s: ReplaySession, last: number, now: number) => paper.Result): string | null {
  const s = session;
  const blocked = tradeBlocker(s);
  if (blocked || !s) return blocked;
  const bar = s.bars[s.cursor];
  const r = fn(s, bar.close, bar.time * 1000);
  if (r.error) return r.error;
  r.events.forEach((e) => notify(e));
  const equity = s.equity.slice(0, -1).concat({ time: bar.time, equity: paper.summarize(r.account, { [s.symbol]: bar.close }).equity });
  set({ account: r.account, equity });
  return null;
}

export const placeReplayOrder = (req: Omit<paper.OrderRequest, "symbol">) =>
  runTrade((s, last, now) => paper.placeOrder(s.account, { ...req, symbol: s.symbol }, last, now));

export const closeReplayPosition = () => runTrade((s, last, now) => paper.closePosition(s.account, s.symbol, last, now));

export function cancelReplayOrder(id: string) {
  if (session) set({ account: paper.cancelOrder(session.account, id) });
}

/**
 * True while the session's candles own this chart cell (loading or playing). The cell then gets no
 * live data: no live paper-trading lines or order actions, no live alert levels, no live klines.
 */
export const rewindOwnsCell = (s: ReplaySession | null, cell: number, symbol: string): boolean =>
  !!s && s.cell === cell && s.symbol === symbol && (s.phase === "active" || s.phase === "loading");

/** Text of the badge on a rewound cell ("Rewind · 15 Jun 25, 00:13 UTC"), or null when the cell shows live data. */
export function rewindBadgeText(s: ReplaySession): string | null {
  if (s.phase === "loading") return "Rewind · loading";
  if (s.phase !== "active") return null;
  const bar = s.bars[s.cursor];
  return bar ? `Rewind · ${formatTime(bar.time)}` : null;
}

/** What exiting shows: the results card whenever any bar was played (even with no trades), else a short note. */
export function exitOutcome(result: ReplayResult | null, reason?: string): { summary: ReplayResult } | { note: string } | null {
  if (result) return { summary: result };
  if (reason) return { note: `${reason} No bars were played.` };
  return null;
}

/** The replay "now": the close price of the newest bar on screen. */
export const replayPrice = (s: ReplaySession | null) => (s && s.phase === "active" ? s.bars[s.cursor]?.close : undefined);
