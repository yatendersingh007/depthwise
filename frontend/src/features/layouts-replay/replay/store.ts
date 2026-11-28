import { useSyncExternalStore } from "react";
import { fetchKlines } from "@/lib/api";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { formatTime } from "@/lib/format";
import { timezoneOf } from "@/lib/markets";
import * as paper from "@/lib/paper";
import { isObject, loadJson, saveJson } from "@/lib/storage";
import { INTERVAL_SECONDS, type Candle, type Interval } from "@/lib/types";
import { barAtOrBefore, barCloseTime } from "../chart/time";
import { REPLAY_BALANCE, SPEEDS, downsample, mergeCandles, nextSpeed, replayStats, runBar, type EquityPoint, type ReplayStats, type Speed } from "./engine";
import { closedBy, randomStartTime, type LockstepTarget } from "./start";

/**
 * One Rewind session at a time, bound to a chart cell. The store owns the
 * replayed candles and a separate paper account; the chart plugin only renders
 * what is here. Linked cells that share their visible range follow the replay
 * clock with their own symbol and timeframe (lockstep, view only). Not
 * persisted, except the speed, the blind choice and past results.
 */
export type ReplayPhase = "selecting" | "loading" | "active" | "error";

/** A linked cell that replays in lockstep: its own candles, shown up to the replay clock. */
export interface PeerFeed {
  symbol: string;
  interval: Interval;
  /** Loaded closed bars, oldest first (may run past the clock; only the closed part is shown). */
  bars: Candle[];
  complete: boolean;
  loading: boolean;
  error: string | null;
}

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
  /** Blind practice: dates stay hidden until the session ends. */
  blind?: boolean;
  /** Linked cells replaying in lockstep, by cell index. */
  peers?: Record<number, PeerFeed>;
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
  /** What the Rewind account settled in (older results: USDT). */
  currency?: string;
}

interface Prefs {
  speed: Speed;
  /** Start new sessions with dates hidden. */
  blind: boolean;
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
/** A random start before the symbol's history begins starts this many bars into it instead. */
const RANDOM_CONTEXT = 100;

let session: ReplaySession | null = null;
let prefs: Prefs | null = null;
let timer: number | null = null;
let ctrl: AbortController | null = null;
let notify: (e: paper.PaperEvent) => void = () => {};
const listeners = new Set<() => void>();
/** Cells that should follow the replay (set by the UI from the link groups), and their loads. */
let lockTargets: LockstepTarget[] = [];
const peerCtrl = new Map<number, AbortController>();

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

/** Pure: turns any stored value into valid replay preferences (anything unusable falls back to the defaults). */
export function parseReplayPrefs(stored: unknown): Prefs {
  const raw: Record<string, unknown> = isObject(stored) ? stored : {};
  return {
    speed: SPEEDS.includes(raw.speed as Speed) ? (raw.speed as Speed) : 1,
    blind: raw.blind === true,
    results: Array.isArray(raw.results)
      ? (raw.results as ReplayResult[]).filter((r) => isObject(r) && typeof r.id === "string" && r.stats).slice(0, MAX_RESULTS)
      : [],
  };
}

let remoteOff: (() => void) | null = null;

export function getPrefs(): Prefs {
  if (prefs) return prefs;
  // Drop the cache when cloud sync replaces it, so setPrefs never saves stale results over the pulled ones.
  if (typeof window !== "undefined")
    remoteOff ??= onRemoteStateApplied((keys) => {
      if (!keys.includes(REPLAY_KEY)) return;
      prefs = null;
      emit();
    });
  prefs = parseReplayPrefs(loadJson<unknown>(REPLAY_KEY, null));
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

/** The Rewind paper account for `symbol`: in its quote currency, with a balance suited to it. */
export function replayAccount(symbol: string): paper.PaperAccount {
  const currency = paper.accountCurrencyFor(symbol);
  return paper.newAccount(paper.defaultBalanceFor(currency, REPLAY_BALANCE), undefined, currency);
}

/** Only fully closed bars: the forming one would leak the live price into the replay. */
const closedBars = (list: readonly Candle[], interval: Interval) => {
  const now = Date.now() / 1000;
  return list.filter((c) => barCloseTime(c.time, interval) <= now);
};

/** Waits for a cell to be picked; click a bar (or choose a date) next. */
export function armReplay(cell: number, symbol: string, interval: Interval) {
  ctrl?.abort();
  stopTimer();
  dropPeers();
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
    // Settles in the replayed pair's own quote (USDC, BTC, EUR...), so every pair can be traded in Rewind.
    account: replayAccount(symbol),
    equity: [],
    startTime: 0,
    startPrice: 0,
    blind: getPrefs().blind,
    peers: {},
  };
  emit();
}

/** Turns blind practice on or off for the next start (remembered for later sessions). */
export function setBlind(blind: boolean) {
  setPrefs({ blind });
  if (session && session.phase !== "active") set({ blind });
}

/**
 * Loads the window around `time` (unix seconds) and starts paused on the bar open at that time.
 * A `random` start that falls before the symbol's history starts a little way into it instead.
 */
export async function startReplayAt(time: number, opts: { random?: boolean } = {}) {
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
    let cursor = barAtOrBefore(bars, time);
    if (cursor < 0 && opts.random && bars.length > 2) cursor = Math.min(bars.length - 2, RANDOM_CONTEXT);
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
      equity: [{ time: bars[cursor].time, equity: session.account.startBalance }],
    });
    // Followers registered while the start was being picked have no bars yet: load them now.
    syncPeers();
    feedPeers();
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

/** Starts at a random past bar (see randomStartTime); pair with blind mode for practice without hindsight. */
export function startReplayRandom(rand: () => number = Math.random) {
  if (!session) return;
  return startReplayAt(randomStartTime(session.interval, Math.floor(Date.now() / 1000), rand), { random: true });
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
  feedPeers();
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

/** One speed step faster (dir 1) or slower (dir -1). Returns the new speed. */
export function stepSpeed(dir: 1 | -1): Speed {
  const next = nextSpeed(getPrefs().speed, dir);
  if (next !== getPrefs().speed) setSpeed(next);
  return next;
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
    feedPeers();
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
  dropPeers();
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
    curve: downsample(
      s.equity.map((p) => p.equity),
      CURVE_POINTS,
    ),
    endedAt: Date.now(),
    currency: s.account.currency,
  };
  setPrefs({ results: [result, ...getPrefs().results].slice(0, MAX_RESULTS) });
  return result;
}

export function clearResults() {
  setPrefs({ results: [] });
}

// --- Lockstep: linked cells follow the replay clock ----------------------------------

/** The replay clock: when the newest bar on screen closed (unix seconds), or null outside an active session. */
export function replayClock(s: ReplaySession | null): number | null {
  if (!s || s.phase !== "active") return null;
  const bar = s.bars[s.cursor];
  return bar ? barCloseTime(bar.time, s.interval) : null;
}

/** What a lockstep cell shows: its bars closed by the replay clock, or null when it is not following. */
export function peerBars(s: ReplaySession | null, cell: number): Candle[] | null {
  const p = s?.peers?.[cell];
  const clock = replayClock(s);
  if (!p || clock == null) return null;
  return p.bars.slice(0, closedBy(p.bars, p.interval, clock));
}

function dropPeers() {
  peerCtrl.forEach((c) => c.abort());
  peerCtrl.clear();
}

const sameTargets = (a: readonly LockstepTarget[], b: readonly LockstepTarget[]) =>
  a.length === b.length && a.every((t, i) => t.cell === b[i].cell && t.symbol === b[i].symbol && t.interval === b[i].interval);

/** Sets which cells follow the replay (the cells linked to it with a shared visible range). */
export function setLockstep(targets: readonly LockstepTarget[]) {
  const next = targets.filter((t) => !session || t.cell !== session.cell);
  if (sameTargets(next, lockTargets)) return;
  lockTargets = next;
  syncPeers();
}

function setPeer(cell: number, patch: Partial<PeerFeed>) {
  const s = session;
  const p = s?.peers?.[cell];
  if (!s || !p) return;
  set({ peers: { ...s.peers, [cell]: { ...p, ...patch } } });
}

/** Loads a follower's history around the clock (first load), or its next page (later). */
async function loadPeer(cell: number, first: boolean) {
  const s = session;
  const p = s?.peers?.[cell];
  const clock = replayClock(s);
  if (!s || !p || clock == null || p.loading) return;
  const c = new AbortController();
  peerCtrl.get(cell)?.abort();
  peerCtrl.set(cell, c);
  setPeer(cell, { loading: true, error: null });
  try {
    const { symbol, interval } = p;
    let bars: Candle[];
    let complete: boolean;
    if (first) {
      const past = await fetchKlines(symbol, interval, { endTime: clock - 1, limit: CONTEXT_BARS, signal: c.signal });
      const startAt = past.length ? past[past.length - 1].time + 1 : clock;
      const ahead = await fetchKlines(symbol, interval, { startTime: startAt, limit: PAGE, signal: c.signal });
      bars = closedBars(mergeCandles(past, ahead), interval);
      complete = ahead.length < PAGE;
    } else {
      const last = p.bars[p.bars.length - 1];
      const next = await fetchKlines(symbol, interval, { startTime: (last?.time ?? clock) + 1, limit: PAGE, signal: c.signal });
      bars = closedBars(mergeCandles(session?.peers?.[cell]?.bars ?? p.bars, next), interval);
      complete = next.length < PAGE;
    }
    if (c.signal.aborted) return;
    const cur = session?.peers?.[cell];
    if (!cur || cur.symbol !== symbol || cur.interval !== interval) return;
    setPeer(cell, { bars, complete, loading: false });
    feedPeers();
  } catch (err) {
    if (c.signal.aborted) return;
    setPeer(cell, { loading: false, error: err instanceof Error ? err.message : String(err) });
  } finally {
    if (peerCtrl.get(cell) === c) peerCtrl.delete(cell);
  }
}

/** Brings the session's followers in line with the targets: new ones load, changed ones reload, the rest drop. */
function syncPeers() {
  const s = session;
  if (!s) return;
  const peers: Record<number, PeerFeed> = {};
  const fresh: number[] = [];
  for (const t of lockTargets) {
    if (t.cell === s.cell) continue;
    const cur = s.peers?.[t.cell];
    if (cur && cur.symbol === t.symbol && cur.interval === t.interval) peers[t.cell] = cur;
    else {
      peerCtrl.get(t.cell)?.abort();
      peerCtrl.delete(t.cell);
      peers[t.cell] = { symbol: t.symbol, interval: t.interval, bars: [], complete: false, loading: false, error: null };
      fresh.push(t.cell);
    }
  }
  for (const k of Object.keys(s.peers ?? {})) {
    const cell = Number(k);
    if (!(cell in peers)) {
      peerCtrl.get(cell)?.abort();
      peerCtrl.delete(cell);
    }
  }
  set({ peers });
  if (s.phase === "active") for (const cell of fresh) void loadPeer(cell, true);
}

/** Loads the next page for followers that are about to run out of bars ahead of the clock. */
function feedPeers() {
  const s = session;
  const clock = replayClock(s);
  if (!s || clock == null) return;
  for (const [k, p] of Object.entries(s.peers ?? {})) {
    if (p.loading || p.error) continue;
    if (p.bars.length === 0) {
      void loadPeer(Number(k), true);
      continue;
    }
    if (p.complete) continue;
    const shown = closedBy(p.bars, p.interval, clock);
    if (p.bars.length - shown < AHEAD) void loadPeer(Number(k), false);
  }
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

/** True when `cell` follows the session in lockstep showing `symbol`. */
export const rewindFollows = (s: ReplaySession | null, cell: number, symbol: string): boolean =>
  !!s && (s.phase === "active" || s.phase === "loading") && s.cell !== cell && s.peers?.[cell]?.symbol === symbol;

/**
 * True while the session's candles own this chart cell (loading or playing), as the Rewind cell or a
 * lockstep follower. The cell then gets no live data: no live paper-trading lines or order actions,
 * no live alert levels, no live klines.
 */
export const rewindOwnsCell = (s: ReplaySession | null, cell: number, symbol: string): boolean =>
  !!s && (s.phase === "active" || s.phase === "loading") && ((s.cell === cell && s.symbol === symbol) || rewindFollows(s, cell, symbol));

/** Text of the badge on a rewound cell ("Rewind · 15 Jun 25, 00:13 UTC"), or null when the cell shows live data. */
export function rewindBadgeText(s: ReplaySession): string | null {
  if (s.phase === "loading") return "Rewind · loading";
  if (s.phase !== "active") return null;
  const bar = s.bars[s.cursor];
  if (!bar) return null;
  return s.blind ? `Rewind · blind · bar ${s.cursor - s.startIndex}` : `Rewind · ${formatTime(bar.time, timezoneOf(s.symbol))}`;
}

/** Badge text on a lockstep follower ("Rewind · linked · 15 Jun 25, 00:00 UTC"). */
export function followerBadgeText(s: ReplaySession, cell: number): string | null {
  const p = s.peers?.[cell];
  if (!p) return null;
  if (s.phase === "loading" || p.loading) return "Rewind · linked · loading";
  if (p.error) return "Rewind · linked · no history";
  const shown = peerBars(s, cell);
  const bar = shown?.at(-1);
  if (!bar) return "Rewind · linked · no bars yet";
  return s.blind ? "Rewind · linked · blind" : `Rewind · linked · ${formatTime(bar.time, timezoneOf(p.symbol))}`;
}

/** What exiting shows: the results card whenever any bar was played (even with no trades), else a short note. */
export function exitOutcome(result: ReplayResult | null, reason?: string): { summary: ReplayResult } | { note: string } | null {
  if (result) return { summary: result };
  if (reason) return { note: `${reason} No bars were played.` };
  return null;
}

/** The replay "now": the close price of the newest bar on screen. */
export const replayPrice = (s: ReplaySession | null) => (s && s.phase === "active" ? s.bars[s.cursor]?.close : undefined);
