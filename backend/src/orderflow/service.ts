import { binanceStream, type StreamMessage } from "../binance/stream.js";
import { SYMBOL_RE } from "../config.js";
import { getAdapter } from "../exchanges/index.js";
import { isKnownSymbol } from "../exchanges/known.js";
import { publish, registerChannel } from "../ws/hub.js";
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

const handlers = new Map<string, (msg: StreamMessage) => void>();
binanceStream.on("message", (msg: StreamMessage) => handlers.get(msg.stream)?.(msg));

const router: StreamRouter = {
  attach(stream, onMessage) {
    handlers.set(stream, onMessage);
    binanceStream.subscribe(stream);
  },
  detach(stream) {
    if (handlers.delete(stream)) binanceStream.unsubscribe(stream);
  },
};

const heatmapKey = (symbol: string) => `of:heatmap:${symbol}`;
const footprintKey = (symbol: string) => `of:footprint:${symbol}`;

const poolOptions = { max: ORDERFLOW.maxSymbols, idleMs: ORDERFLOW.idleMs, evictAfterMs: ORDERFLOW.evictAfterMs };

export const heatmaps = new TrackerPool(
  (symbol) =>
    new HeatmapTracker(symbol, router, (column, step) =>
      publish(heatmapKey(symbol), { type: "heatmap", symbol, step, bucketMs: ORDERFLOW.heatmapBucketMs, column }),
    ),
  poolOptions,
);

export const footprints = new TrackerPool((symbol) => {
  const tracker: FootprintTracker = new FootprintTracker(symbol, router, ({ bars, large }) =>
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
