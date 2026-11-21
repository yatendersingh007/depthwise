import type { ISeriesPrimitive, ISeriesPrimitiveAxisView, SeriesAttachedParameter, Time } from "lightweight-charts";
import type { ChartPlugin, ChartPluginContext } from "@/lib/registry";
import { getLayouts, subscribeLayouts } from "../layouts/store";
import { barCloseTime, formatCountdown } from "./time";

/** How long after a bar's close the countdown keeps showing 00:00 while the next bar arrives. */
const GRACE_S = 5;
/** Offset below the last-price label (its height at the chart's 11px axis font). */
const LABEL_STEP = 19;

/** A price-axis label under the last price showing the time left until the bar closes. */
class CountdownLabel implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private view: ISeriesPrimitiveAxisView;
  private views: readonly ISeriesPrimitiveAxisView[];

  constructor(private ctx: ChartPluginContext) {
    this.view = {
      coordinate: () => -1e4,
      fixedCoordinate: () => this.y() ?? undefined,
      text: () => this.text(),
      textColor: () => this.ctx.palette.onColor,
      backColor: () => this.color(),
      visible: () => this.y() != null,
      tickVisible: () => false,
    };
    this.views = [this.view];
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

  priceAxisViews() {
    return getLayouts()?.countdown === false ? [] : this.views;
  }

  private remaining(): number | null {
    const last = this.ctx.candles().at(-1);
    if (!last) return null;
    const left = barCloseTime(last.time, this.ctx.interval) - Date.now() / 1000;
    // Historical data on screen (bar replay) or a stalled feed: nothing to count down.
    return left < -GRACE_S ? null : Math.max(0, left);
  }

  private y(): number | null {
    const last = this.ctx.candles().at(-1);
    if (!last || this.remaining() == null) return null;
    const y = this.ctx.mainSeries.priceToCoordinate(last.close);
    return y == null ? null : y + LABEL_STEP;
  }

  private text() {
    return formatCountdown(this.remaining() ?? 0);
  }

  private color() {
    const { palette, mainSeries } = this.ctx;
    const type = mainSeries.seriesType();
    if (type === "Line" || type === "Area") return palette.line;
    const last = this.ctx.candles().at(-1);
    return last && last.close < last.open ? palette.down : palette.up;
  }
}

export const countdownPlugin: ChartPlugin = {
  id: "layouts.countdown",
  mount(ctx) {
    const label = new CountdownLabel(ctx);
    ctx.mainSeries.attachPrimitive(label);
    const timer = window.setInterval(() => label.tick(), 1000);
    const unsubscribe = subscribeLayouts(() => label.tick());
    return {
      update(next) {
        label.setContext(next);
      },
      destroy() {
        window.clearInterval(timer);
        unsubscribe();
        ctx.mainSeries.detachPrimitive(label);
      },
    };
  },
};
