import type { Candle } from "../binance/rest.js";
import { calendarForSymbol, missedBars, type CalendarDef } from "../calendar/index.js";
import type { StreamMessage } from "../binance/stream.js";
import type { Interval } from "../config.js";
import type { Feed } from "../exchanges/types.js";
import type { Notifier } from "./delivery/index.js";
import { isJsonText } from "./delivery/webhook.js";
import { evaluateAlert, fmt, isExpired, shouldFire, type Evaluation } from "./evaluate.js";
import type { AlertsRepo } from "./repo.js";
import { lookback, type Alert } from "./schema.js";

export interface EngineDeps {
  repo: AlertsRepo;
  notifier: Notifier;
  /** Ref-counted upstream subscription (the WebSocket hub). Returns an unsubscribe. */
  subscribe(stream: string, listener: (msg: StreamMessage) => void): () => void;
  loadHistory(symbol: string, interval: Interval, limit: number): Promise<Candle[]>;
  streamName(symbol: string, interval: Interval): string;
  /** Most distinct upstream streams the engine may hold at once (default DEFAULT_MAX_ALERT_STREAMS). */
  maxStreams?: number;
  /**
   * How fresh the symbol's feed is (data-lic-2b). Alert copy for a feed that is not live says so,
   * so a delayed or end-of-day value is never announced as if it had just traded. Default: live.
   */
  feedOf?(symbol: string): AlertFeed;
  now?: () => number;
  log?: Pick<Console, "warn" | "error">;
}

/** The freshness facts alert copy needs (a subset of FeedStamp). */
export interface AlertFeed {
  feed: Feed;
  delaySec: number;
}

/** " · Data delayed 15 min" for a feed that is not live; "" for a live one. */
export function feedNote(f: AlertFeed | undefined): string {
  if (!f || f.feed === "live") return "";
  if (f.feed === "delayed") return ` · Data delayed ${Math.max(1, Math.round(f.delaySec / 60))} min`;
  if (f.feed === "eod") return " · End-of-day data";
  if (f.feed === "daily_ref") return " · Daily reference rate";
  if (f.feed === "annual") return " · Annual statistics";
  return " · Market closed; last available value";
}

/** One upstream kline stream shared by every alert on that symbol and interval. */
interface StreamState {
  symbol: string;
  interval: Interval;
  /** The trading calendar of the symbol: closures between sessions are not feed gaps. */
  calendar: CalendarDef;
  candles: Candle[];
  /** Bars loaded at the last history fetch. */
  depth: number;
  ready: boolean;
  loading: boolean;
  prevPrice: number | null;
  alerts: Map<string, Armed>;
  release: () => void;
  retry?: NodeJS.Timeout;
  /** The last history load failed (alerts on this stream cannot evaluate until a retry succeeds). */
  failing?: boolean;
}

interface Armed {
  alert: Alert;
  /** Whether the conditions held at the previous evaluation (edge detection for every_time). */
  wasMet: boolean;
}

/**
 * Nominal bar length, used only to notice gaps in the live feed (e.g. after a reconnect). The
 * check counts bars the symbol's trading calendar expected between two updates, so an overnight,
 * weekend or holiday closure on a session market is not taken for a gap (and does not trigger a
 * history re-download at every open); crypto keeps the plain 1.5-bar rule.
 */
const BAR_SECONDS: Record<Interval, number> = {
  "1m": 60, "3m": 180, "5m": 300, "15m": 900, "30m": 1800, "1h": 3600, "2h": 7200, "4h": 14400,
  "6h": 21600, "12h": 43200, "1d": 86400, "3d": 259200, "1w": 604800, "1M": 2678400,
};

const HISTORY_RETRY_MS = 30_000;
/**
 * Alerts share the hub's per-source topic budget (900 by default) with every browser, so they may
 * hold at most about a quarter of it. Alerts beyond that wait, unarmed, until a stream frees up.
 */
export const DEFAULT_MAX_ALERT_STREAMS = 250;
const EXPIRY_SWEEP_MS = 60_000;
/** Extra bars kept beyond the deepest lookback. */
const SLACK = 50;

const TOKEN_RE = /\{\{\s*(symbol|interval|price|time|name)\s*\}\}|\{\s*(symbol|interval|price|time|name)\s*\}/g;

/** "2026-11-22 10:15 UTC": the firing time in a custom message, always UTC so it reads the same everywhere. */
const utcStamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 16).replace("T", " ")} UTC`;

type MessageAlert = Pick<Alert, "message" | "symbol" | "interval"> & { name?: string };

function fill(a: MessageAlert, price: string, firedAt: number) {
  return a.message!.replace(TOKEN_RE, (_, legacy: string | undefined, key: string | undefined) => {
    const k = legacy ?? key;
    return k === "symbol" ? a.symbol : k === "interval" ? a.interval : k === "time" ? utcStamp(firedAt) : k === "name" ? (a.name ?? "") : price;
  });
}

/**
 * Fills {symbol}, {price}, {interval}, {time} and {name} in a custom alert message. The older
 * double-brace form ({{symbol}}) is still accepted for messages saved before the switch.
 * A message that is JSON once filled gets a plain price (64250.5, no grouping) so it stays valid
 * JSON for webhook receivers; any other message gets the readable price (64,250.5).
 * With no custom message, the condition readings are sent. When the symbol's feed is not live,
 * readable messages end with a note saying so (JSON messages stay untouched for receivers).
 */
export function renderMessage(a: MessageAlert, ev: Pick<Evaluation, "price" | "readings">, firedAt: number, feed?: AlertFeed): string {
  if (!a.message) return `${a.symbol} ${a.interval}: ${ev.readings.join(" · ")}${feedNote(feed)}`;
  const plain = fill(a, String(ev.price), firedAt);
  return isJsonText(plain) ? plain : fill(a, fmt(ev.price), firedAt) + feedNote(feed);
}

/**
 * Evaluates every active alert against the live Binance kline streams: on each tick (the
 * forming bar's update) for "tick" alerts and on each closed bar for "close" alerts.
 * Streams are subscribed through the hub only while some alert needs them.
 */
export class AlertEngine {
  private streams = new Map<string, StreamState>();
  private byAlert = new Map<string, string>();
  /** Active alerts that found no room for a new stream; armed again when one frees up. */
  private parked = new Set<string>();
  private readonly maxStreams: number;
  private started = false;
  private sweep?: NodeJS.Timeout;
  private readonly now: () => number;
  private readonly log: Pick<Console, "warn" | "error">;

  constructor(private deps: EngineDeps) {
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? console;
    this.maxStreams = deps.maxStreams ?? DEFAULT_MAX_ALERT_STREAMS;
  }

  start() {
    if (this.started) return;
    this.started = true;
    for (const a of this.deps.repo.listActive()) this.arm(a);
    this.sweep = setInterval(() => this.expireDue(), EXPIRY_SWEEP_MS);
    this.sweep.unref();
  }

  stop() {
    this.started = false;
    clearInterval(this.sweep);
    for (const s of this.streams.values()) {
      clearTimeout(s.retry);
      s.release();
    }
    this.streams.clear();
    this.byAlert.clear();
    this.parked.clear();
  }

  /** Re-reads an alert after it was created or edited (no-op before start). */
  refresh(alertId: string) {
    if (!this.started) return;
    this.disarm(alertId);
    const a = this.deps.repo.get(alertId);
    if (a) this.arm(a);
  }

  remove(alertId: string) {
    if (this.started) this.disarm(alertId);
  }

  /** True while the alert's stream cannot load history (it is not evaluating until a retry succeeds). */
  isPaused(alertId: string): boolean {
    if (this.parked.has(alertId)) return true;
    const key = this.byAlert.get(alertId);
    return !!(key && this.streams.get(key)?.failing);
  }

  /** False when this symbol and interval would need a new stream and the engine's stream cap is reached. */
  hasRoomFor(symbol: string, interval: Interval): boolean {
    return this.streams.size < this.maxStreams || this.streams.has(this.deps.streamName(symbol, interval));
  }

  /** Number of upstream streams in use (for health/diagnostics and tests). */
  get streamCount() {
    return this.streams.size;
  }

  private arm(a: Alert) {
    if (!a.active) return;
    if (isExpired(a, this.now())) {
      this.deps.repo.setActive(a.id, false);
      return;
    }
    const key = this.deps.streamName(a.symbol, a.interval);
    let s = this.streams.get(key);
    if (!s) {
      if (this.streams.size >= this.maxStreams) {
        if (!this.parked.has(a.id)) this.log.warn(`[alerts] stream cap of ${this.maxStreams} reached; alert ${a.id} (${a.symbol} ${a.interval}) is waiting`);
        this.parked.add(a.id);
        return;
      }
      s = {
        symbol: a.symbol,
        interval: a.interval,
        calendar: calendarForSymbol(a.symbol),
        candles: [],
        depth: 0,
        ready: false,
        loading: false,
        prevPrice: null,
        alerts: new Map(),
        release: () => {},
      };
      this.streams.set(key, s);
      const state = s;
      s.release = this.deps.subscribe(key, (msg) => this.onMessage(state, msg));
    }
    s.alerts.set(a.id, { alert: a, wasMet: false });
    this.byAlert.set(a.id, key);
    if (this.needed(s) > s.depth) void this.loadHistory(s);
  }

  private disarm(alertId: string) {
    this.parked.delete(alertId);
    const key = this.byAlert.get(alertId);
    if (!key) return;
    this.byAlert.delete(alertId);
    const s = this.streams.get(key);
    if (!s) return;
    s.alerts.delete(alertId);
    if (s.alerts.size === 0) {
      clearTimeout(s.retry);
      s.release();
      this.streams.delete(key);
      this.armParked();
    }
  }

  /** A stream freed up: let waiting alerts take the room, oldest first. */
  private armParked() {
    for (const id of [...this.parked]) {
      if (this.streams.size >= this.maxStreams) return;
      this.parked.delete(id);
      const a = this.deps.repo.get(id);
      if (a) this.arm(a);
    }
  }

  private needed(s: StreamState) {
    let n = 2;
    for (const { alert } of s.alerts.values()) n = Math.max(n, lookback(alert.conditions));
    return n;
  }

  private async loadHistory(s: StreamState) {
    if (s.loading) return;
    s.loading = true;
    const want = this.needed(s);
    try {
      const candles = await this.deps.loadHistory(s.symbol, s.interval, Math.min(want + SLACK, 1000));
      if (this.streams.get(this.deps.streamName(s.symbol, s.interval)) !== s) return; // removed meanwhile
      s.candles = candles;
      s.depth = want;
      s.ready = true;
      s.failing = false;
    } catch (err) {
      // Removed (or the engine stopped) while the load was in flight: do not arm an orphan retry loop.
      if (this.streams.get(this.deps.streamName(s.symbol, s.interval)) !== s) return;
      s.failing = true;
      this.log.warn(`[alerts] history for ${s.symbol} ${s.interval} failed: ${err instanceof Error ? err.message : err}`);
      clearTimeout(s.retry);
      s.retry = setTimeout(() => void this.loadHistory(s), HISTORY_RETRY_MS);
      s.retry.unref();
    } finally {
      s.loading = false;
    }
    if (s.ready && this.needed(s) > s.depth) void this.loadHistory(s); // an alert needing more arrived meanwhile
  }

  private onMessage(s: StreamState, msg: StreamMessage) {
    if (msg.type !== "kline" || !s.ready) return;
    const bar = msg.candle;
    const last = s.candles.at(-1);
    if (last && bar.time < last.time) return;
    if (last && bar.time === last.time) s.candles[s.candles.length - 1] = bar;
    else {
      if (last && s.interval !== "1M" && missedBars(s.calendar, last.time * 1000, bar.time * 1000, BAR_SECONDS[s.interval] * 1000) > 0) {
        s.ready = false; // missed bars: refetch rather than compute on a gapped series
        s.depth = 0;
        void this.loadHistory(s);
        return;
      }
      s.candles.push(bar);
      const keep = s.depth + SLACK;
      if (s.candles.length > keep) s.candles.splice(0, s.candles.length - keep);
    }
    this.evaluate(s, msg.closed);
    s.prevPrice = bar.close;
  }

  private evaluate(s: StreamState, closed: boolean) {
    const now = this.now();
    const bar = s.candles.at(-1)!;
    for (const armed of [...s.alerts.values()]) {
      const a = armed.alert;
      if (isExpired(a, now)) {
        this.deps.repo.setActive(a.id, false);
        this.disarm(a.id);
        continue;
      }
      if (a.evaluateOn === "close" && !closed) continue;
      const ev = evaluateAlert(a.conditions, { candles: s.candles, prevPrice: a.evaluateOn === "tick" ? s.prevPrice : null });
      const fire = shouldFire(a, ev.met, armed.wasMet, now, bar.time);
      armed.wasMet = ev.met;
      if (fire) this.fire(armed, ev, bar.time, now);
    }
  }

  private fire(armed: Armed, ev: Evaluation, barTime: number, now: number) {
    const a = armed.alert;
    const { repo, notifier } = this.deps;
    const message = renderMessage(a, ev, now, this.deps.feedOf?.(a.symbol));

    let eventId: number;
    try {
      repo.markFired(a.id, now, barTime);
      eventId = repo.addEvent(a, ev.price, message, now);
    } catch (err) {
      // The alert or its owner was deleted under us (e.g. account removal): stop evaluating it.
      this.log.error(`[alerts] could not record firing of ${a.id}:`, err);
      this.disarm(a.id);
      return;
    }
    armed.alert = { ...a, lastTriggeredAt: now, lastBarTime: barTime, triggerCount: a.triggerCount + 1 };
    if (a.triggerMode === "once") this.disarm(a.id);
    if (a.channels.length === 0) return;
    notifier
      .deliver({ eventId, alert: a, price: ev.price, message, readings: ev.readings, firedAt: now }, a.channels)
      .then((d) => repo.setDeliveries(eventId, d))
      .catch((err) => this.log.error("[alerts] delivery failed:", err));
  }

  private expireDue() {
    const now = this.now();
    for (const s of [...this.streams.values()]) {
      for (const { alert } of [...s.alerts.values()]) {
        if (isExpired(alert, now)) {
          this.deps.repo.setActive(alert.id, false);
          this.disarm(alert.id);
        }
      }
    }
  }
}
