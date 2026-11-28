import { CRYPTO_PAIR_RE as SYMBOL_RE } from "../config.js";
import { getAdapter } from "../exchanges/index.js";
import { isKnownSymbol } from "../exchanges/known.js";
import { publish, registerChannel, subscribeStream } from "../ws/hub.js";
import { ORDERFLOW } from "./config.js";
import { TrackerPool, type Disposable } from "./pool.js";
import { FootprintTracker, HeatmapTracker, type StreamRouter } from "./trackers.js";

/**
 * Wires the order-flow trackers to the upstream stream and to two WebSocket
 * channels (registered on import):
 *   → { op: "sub" | "unsub", channel: "heatmap" | "footprint", symbol }
 *   ← { type: "heatmap", symbol, step, bucketMs, column }          one closed column per bucket
 *   ← { type: "footprint", symbol, tick, threshold, coverageStart, bars, large }  changed 1m bars, every 500 ms
 */

/**
 * Trackers read their streams through the hub, so a depth or trade topic a browser already has open
 * is shared (one upstream subscription) and the hub's per-source topic count stays right.
 */
const releases = new Map<string, () => void>();

export const streamRouter: StreamRouter = {
  attach(stream, onMessage) {
    releases.get(stream)?.();
    releases.set(stream, subscribeStream(stream, onMessage));
  },
  detach(stream) {
    releases.get(stream)?.();
    releases.delete(stream);
  },
};

const heatmapKey = (symbol: string) => `of:heatmap:${symbol}`;
const footprintKey = (symbol: string) => `of:footprint:${symbol}`;

const poolOptions = { max: ORDERFLOW.maxSymbols, idleMs: ORDERFLOW.idleMs, evictAfterMs: ORDERFLOW.evictAfterMs, restLifeMs: ORDERFLOW.restLifeMs };

export const heatmaps = new TrackerPool(
  (symbol) =>
    new HeatmapTracker(symbol, streamRouter, (column, step) =>
      publish(heatmapKey(symbol), { type: "heatmap", symbol, step, bucketMs: ORDERFLOW.heatmapBucketMs, column }),
    ),
  poolOptions,
);

export const footprints = new TrackerPool((symbol) => {
  const tracker: FootprintTracker = new FootprintTracker(symbol, streamRouter, ({ bars, large }) =>
    publish(footprintKey(symbol), {
      type: "footprint",
      symbol,
      tick: tracker.book.tick,
      threshold: tracker.book.largeThreshold,
      coverageStart: tracker.book.coverageStart,
      bars,
      large,
    }),
  );
  return tracker;
}, poolOptions);

/** A channel backed by a tracker pool; the hub calls start/stop for the first/last subscriber. */
function poolChannel<T extends Disposable>(name: string, pool: TrackerPool<T>, key: (symbol: string) => string) {
  const held = new Set<string>();
  const prefix = key("");
  registerChannel(name, {
    source: "binance",
    capability: "orderflow",
    key: (msg) => (SYMBOL_RE.test(msg.symbol) ? key(msg.symbol) : null),
    // Made-up symbols must not take a tracker slot (same rule as the REST routes).
    accept: (msg) => isKnownSymbol(getAdapter("binance", "spot"), msg.symbol),
    start(stream) {
      if (!pool.acquire(stream.slice(prefix.length))) return false;
      held.add(stream);
      return true;
    },
    stop(stream) {
      if (held.delete(stream)) pool.release(stream.slice(prefix.length));
    },
  });
}

poolChannel("heatmap", heatmaps, heatmapKey);
poolChannel("footprint", footprints, footprintKey);
