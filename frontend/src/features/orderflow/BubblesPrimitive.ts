import { compact } from "@/lib/format";
import { withAlpha } from "./color";
import type { FootprintFeed } from "./feeds";
import { CanvasPrimitive, timeToX, visibleRange, type DrawScope, type LayerContext, type Target } from "./primitive";
import type { LargeTrade } from "./types";

const MAX_DRAWN = 1500;
const MIN_R = 3;
const MAX_R = 26;

/** First index in sorted `trades` with time ≥ t. */
function lowerBound(trades: readonly LargeTrade[], t: number) {
  let lo = 0;
  let hi = trades.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (trades[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Large trades as bubbles at their time and price; area ∝ notional, green for buys, red for sells. */
export class BubblesPrimitive extends CanvasPrimitive {
  private feed: FootprintFeed | null = null;

  constructor() {
    super("top");
  }

  setFeed(feed: FootprintFeed | null) {
    this.feed = feed;
    this.redraw();
  }

  protected render(target: Target, scope: DrawScope, layer: LayerContext) {
    const feed = this.feed;
    const threshold = feed?.threshold;
    if (!feed || !threshold || feed.large.length === 0) return;
    const range = visibleRange(scope);
    if (!range) return;
    const { candles } = scope;
    const from = candles[range.from].time * 1000;
    const to = (candles[range.to].time + layer.barSeconds) * 1000;
    let start = lowerBound(feed.large, from);
    const end = lowerBound(feed.large, to);
    start = Math.max(start, end - MAX_DRAWN);
    const visible = feed.large.slice(start, end).sort((a, b) => b.p * b.q - a.p * a.q); // big first, small on top
    const pal = layer.palette;

    target.useMediaCoordinateSpace(({ context: ctx }) => {
      ctx.lineWidth = 1.25;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `600 10px ${pal.fontFamily}`;
      for (const t of visible) {
        const x = timeToX(scope, layer.barSeconds, t.t / 1000);
        const y = scope.series.priceToCoordinate(t.p);
        if (x == null || y == null) continue;
        const notional = t.p * t.q;
        const r = Math.min(MAX_R, Math.max(MIN_R, 4 * Math.sqrt(notional / threshold)));
        const color = t.s ? pal.down : pal.up;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fillStyle = withAlpha(color, 0.26);
        ctx.fill();
        ctx.strokeStyle = withAlpha(color, 0.9);
        ctx.stroke();
        if (r >= 14) {
          ctx.fillStyle = pal.text;
          ctx.fillText(compact(notional), x, y);
        }
      }
    });
  }
}
