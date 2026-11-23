import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import { isChartsOnly } from "@/lib/markets";
import { INTERVAL_SECONDS } from "@/lib/types";
import { BubblesPrimitive } from "./BubblesPrimitive";
import { footprintFeeds, heatmapFeeds, type FootprintFeed, type HeatmapFeed } from "./feeds";
import { FOOTPRINT_SPACING, FootprintPrimitive } from "./FootprintPrimitive";
import { HeatmapPrimitive } from "./HeatmapPrimitive";
import type { CanvasPrimitive } from "./primitive";
import { getSettings, subscribeSettings, type OrderflowSettings } from "./settings";

interface FeedLike {
  symbol: string;
  subscribe(fn: () => void): () => void;
}

interface FeedRegistry<F extends FeedLike> {
  acquire(symbol: string): F;
  release(feed: F): void;
}

interface LayerSpec<F extends FeedLike, P extends CanvasPrimitive> {
  id: string;
  create(): P;
  feeds: FeedRegistry<F>;
  enabled(s: OrderflowSettings): boolean;
  setFeed(p: P, feed: F | null): void;
  /** Applies settings; `prev` is null on mount. */
  configure?(p: P, s: OrderflowSettings, ctx: ChartPluginContext, prev: OrderflowSettings | null): void;
}

/**
 * A chart plugin that keeps one series primitive attached while its setting
 * is on, fed by the shared per-symbol feed, and redrawn when data arrives.
 */
function layerPlugin<F extends FeedLike, P extends CanvasPrimitive>(spec: LayerSpec<F, P>): ChartPlugin {
  return {
    id: spec.id,
    mount(initial) {
      let ctx = initial;
      const prim = spec.create();
      let attached = false;
      let feed: F | null = null;
      let offFeed = () => {};
      let prev: OrderflowSettings | null = null;

      const setFeed = (symbol: string | null) => {
        if ((feed?.symbol ?? null) === symbol) return;
        offFeed();
        offFeed = () => {};
        if (feed) spec.feeds.release(feed);
        feed = symbol ? spec.feeds.acquire(symbol) : null;
        if (feed) offFeed = feed.subscribe(() => prim.redraw());
        spec.setFeed(prim, feed);
      };

      const sync = () => {
        const s = getSettings();
        // Indian (charts-only) markets have no trade tape or order-flow feed.
        const on = spec.enabled(s) && !isChartsOnly(ctx.symbol);
        if (on !== attached) {
          if (on) ctx.mainSeries.attachPrimitive(prim);
          else ctx.mainSeries.detachPrimitive(prim);
          attached = on;
        }
        setFeed(on ? ctx.symbol : null);
        prim.setLayer({ candles: ctx.candles, barSeconds: INTERVAL_SECONDS[ctx.interval], palette: ctx.palette });
        spec.configure?.(prim, s, ctx, prev);
        prev = s;
      };

      sync();
      const offSettings = subscribeSettings(sync);
      return {
        update(next) {
          ctx = next;
          sync();
        },
        destroy() {
          offSettings();
          setFeed(null);
          if (attached) ctx.mainSeries.detachPrimitive(prim);
        },
      };
    },
  };
}

export const heatmapPlugin = layerPlugin<HeatmapFeed, HeatmapPrimitive>({
  id: "orderflow-heatmap",
  create: () => new HeatmapPrimitive(),
  feeds: heatmapFeeds,
  enabled: (s) => s.heatmap,
  setFeed: (p, f) => p.setFeed(f),
  configure: (p, s) => p.setIntensity(s.intensity),
});

export const footprintPlugin = layerPlugin<FootprintFeed, FootprintPrimitive>({
  id: "orderflow-footprint",
  create: () => new FootprintPrimitive(),
  feeds: footprintFeeds,
  enabled: (s) => s.footprint !== "off",
  setFeed: (p, f) => p.setFeed(f),
  configure(p, s, ctx, prev) {
    p.setMode(s.footprint);
    // Switching the footprint chart mode on widens the bars of the focused chart so cells are legible.
    if (prev && prev.footprint !== "on" && s.footprint === "on" && ctx.active) {
      const ts = ctx.chart.timeScale();
      ts.applyOptions({ barSpacing: Math.max(ts.options().barSpacing, FOOTPRINT_SPACING) });
    }
  },
});

export const bubblesPlugin = layerPlugin<FootprintFeed, BubblesPrimitive>({
  id: "orderflow-bubbles",
  create: () => new BubblesPrimitive(),
  feeds: footprintFeeds,
  enabled: (s) => s.bubbles,
  setFeed: (p, f) => p.setFeed(f),
});
