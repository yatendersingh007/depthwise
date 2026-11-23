import type {
  IPrimitivePaneRenderer,
  IPrimitivePaneView,
  ISeriesPrimitive,
  ISeriesPrimitiveAxisView,
  SeriesAttachedParameter,
  Time,
} from "lightweight-charts";
import type { VolumeProfile } from "@/lib/indicators";
import { COLORS } from "@/lib/indicatorPalette";

type Target = Parameters<IPrimitivePaneRenderer["draw"]>[0];

export interface ProfileStyle {
  /** POC and value-area line color (the instance color). */
  color: string;
  /** Histogram width as a fraction of the pane width. */
  widthRatio: number;
  /** Text color for the POC axis label. */
  labelText: string;
}

/**
 * Draws a volume profile as horizontal bars along the right edge of the price
 * pane, behind the candles, with the POC line and dashed value-area edges.
 */
export class VolumeProfilePrimitive implements ISeriesPrimitive<Time> {
  private param: SeriesAttachedParameter<Time> | null = null;
  private profile: VolumeProfile | null = null;
  private style: ProfileStyle = { color: COLORS.cyan, widthRatio: 0.3, labelText: COLORS.light };
  private readonly views: readonly IPrimitivePaneView[];
  private readonly axis: ISeriesPrimitiveAxisView;

  constructor() {
    const renderer: IPrimitivePaneRenderer = { draw: () => {}, drawBackground: (target) => this.draw(target) };
    this.views = [{ zOrder: () => "bottom", renderer: () => renderer }];
    this.axis = {
      coordinate: () => this.priceY(this.pocPrice()) ?? -100,
      text: () => "POC",
      textColor: () => this.style.labelText,
      backColor: () => this.style.color,
      visible: () => this.profile != null && this.pocPrice() != null,
    };
  }

  attached(param: SeriesAttachedParameter<Time>) {
    this.param = param;
  }

  detached() {
    this.param = null;
  }

  paneViews() {
    return this.views;
  }

  priceAxisViews() {
    return [this.axis];
  }

  setData(profile: VolumeProfile | null, style: ProfileStyle) {
    this.profile = profile;
    this.style = style;
    this.param?.requestUpdate();
  }

  private priceY(price: number | null) {
    if (price == null || !this.param) return null;
    return this.param.series.priceToCoordinate(price);
  }

  private pocPrice() {
    const p = this.profile;
    return p ? p.low + (p.poc + 0.5) * p.step : null;
  }

  private draw(target: Target) {
    const p = this.profile;
    if (!p || !this.param || p.total <= 0) return;
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const max = Math.max(...p.rows.map((r) => r.up + r.down));
      if (max <= 0) return;
      const maxLen = mediaSize.width * this.style.widthRatio;
      const right = mediaSize.width;
      p.rows.forEach((row, i) => {
        const top = this.priceY(p.low + (i + 1) * p.step);
        const bottom = this.priceY(p.low + i * p.step);
        if (top == null || bottom == null) return;
        const y = Math.min(top, bottom) + 0.5;
        const h = Math.max(1, Math.abs(bottom - top) - 1);
        const inValue = i >= p.val && i <= p.vah;
        const upLen = (row.up / max) * maxLen;
        const downLen = (row.down / max) * maxLen;
        ctx.fillStyle = inValue ? COLORS.profileValueUp : COLORS.profileUp;
        ctx.fillRect(right - upLen - downLen, y, upLen, h);
        ctx.fillStyle = inValue ? COLORS.profileValueDown : COLORS.profileDown;
        ctx.fillRect(right - downLen, y, downLen, h);
      });
      const line = (price: number, dashed: boolean, width: number) => {
        const y = this.priceY(price);
        if (y == null) return;
        ctx.save();
        ctx.strokeStyle = this.style.color;
        ctx.lineWidth = width;
        ctx.setLineDash(dashed ? [4, 4] : []);
        ctx.beginPath();
        ctx.moveTo(0, Math.round(y) + 0.5);
        ctx.lineTo(right, Math.round(y) + 0.5);
        ctx.stroke();
        ctx.restore();
      };
      line(p.low + (p.vah + 1) * p.step, true, 1);
      line(p.low + p.val * p.step, true, 1);
      const poc = this.pocPrice();
      if (poc != null) line(poc, false, 1.5);
    });
  }
}
