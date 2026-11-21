import type { IPrimitivePaneRenderer, IPrimitivePaneView, ISeriesPrimitive, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import { getLayouts, subscribeLayouts } from "../layouts/store";
import { barProgress } from "./time";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

/** Tag rows, in CSS pixels: the price row is centered on the last price, the timer row sits under it. */
const PRICE_ROW = 20;
const TIMER_ROW = 15;
const PAD = 3;

let monoFont: string | null = null;
/** The app's number font (JetBrains Mono through --font-mono-stack), read once. */
function mono(): string {
  if (monoFont) return monoFont;
  const v = typeof document === "undefined" ? "" : getComputedStyle(document.documentElement).getPropertyValue("--font-mono-stack").trim();
  return (monoFont = v || "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace");
}

/**
 * Our own last-price tag on the price axis: the price, and under it a thin bar that fills as the
 * candle's interval elapses with the time left inside, prefixed ▲/▼ so direction never rests on
 * color alone. It is drawn on the axis' top layer, so indicator value labels can't hide it, and
 * covers the library's plain last-price label while it shows. With nothing to count down
 * (Rewind, a stalled feed, the toggle off) it is not drawn and the plain label shows instead.
 */
class CountdownTag implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private readonly views: readonly IPrimitivePaneView[];

  constructor(private ctx: ChartPluginContext) {
    const renderer: IPrimitivePaneRenderer = { draw: (t) => this.draw(t) };
    this.views = [{ zOrder: () => "top", renderer: () => renderer }];
  }

  setContext(ctx: ChartPluginContext) {
    this.ctx = ctx;
    this.param?.requestUpdate();
  }

  tick() {
    this.param?.requestUpdate();
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this.param = param;
  }

  detached() {
    this.param = null;
  }

  priceAxisPaneViews() {
    return getLayouts()?.countdown === false ? [] : this.views;
  }

  private color(up: boolean) {
    const { palette, mainSeries } = this.ctx;
    const type = mainSeries.seriesType();
    if (type === "Line" || type === "Area") return palette.line;
    return up ? palette.up : palette.down;
  }

  private draw(target: Target) {
    const { mainSeries, palette, interval } = this.ctx;
    const last = this.ctx.candles().at(-1);
    const progress = barProgress(last, interval, Date.now() / 1000);
    if (!last || !progress) return;
    const y = mainSeries.priceToCoordinate(last.close);
    if (y == null) return;
    const price = mainSeries.priceFormatter().format(last.close);
    const bg = this.color(last.close >= last.open);
    const font = mono();

    target.useMediaCoordinateSpace(({ context: c, mediaSize }) => {
      const w = mediaSize.width;
      const top = Math.round(y - PRICE_ROW / 2);
      const height = PRICE_ROW + TIMER_ROW;
      c.save();
      // Tag body.
      c.fillStyle = bg;
      c.beginPath();
      c.roundRect(0, top, w, height, [0, 4, 4, 0]);
      c.fill();
      c.fillStyle = palette.onColor;
      c.textBaseline = "middle";
      c.textAlign = "left";
      c.font = `600 11px ${font}`;
      c.fillText(price, 6, top + PRICE_ROW / 2, w - 9);
      // Timer row: a sunken track that fills with the elapsed share of the bar.
      const tx = PAD;
      const ty = top + PRICE_ROW;
      const tw = w - PAD * 2;
      const th = TIMER_ROW - PAD;
      c.globalAlpha = 0.28;
      c.fillStyle = palette.bg;
      c.fillRect(tx, ty, tw, th);
      c.globalAlpha = 0.32;
      c.fillStyle = palette.onColor;
      c.fillRect(tx, ty, Math.round(tw * progress.elapsed), th);
      c.globalAlpha = 1;
      c.fillStyle = palette.onColor;
      c.font = `600 10px ${font}`;
      c.fillText(progress.text, tx + 3, ty + th / 2 + 0.5, tw - 6);
      c.restore();
    });
  }
}

export const countdownPlugin: ChartPlugin = {
  id: "layouts.countdown",
  mount(ctx) {
    const tag = new CountdownTag(ctx);
    ctx.mainSeries.attachPrimitive(tag);
    const timer = window.setInterval(() => tag.tick(), 1000);
    const unsubscribe = subscribeLayouts(() => tag.tick());
    return {
      update(next) {
        tag.setContext(next);
      },
      destroy() {
        window.clearInterval(timer);
        unsubscribe();
        ctx.mainSeries.detachPrimitive(tag);
      },
    };
  },
};
