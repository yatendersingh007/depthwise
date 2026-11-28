import { arrowHead, line, polyline, roundRect, withAlpha } from "@/lib/canvas";
import { compact, formatMoney, formatQty } from "@/lib/format";
import {
  FIB_CHANNEL,
  FIB_EXTENSION,
  FIB_RETRACEMENT,
  FIB_SEQUENCE,
  clipLine,
  fibExtensionPrice,
  fibPrice,
  fibTimeZones,
  formatDuration,
  gannPoints,
  plannerFigures,
  positionOutcome,
  roundTripFee,
  ticksBetween,
  type PlannerFigures,
  type PositionOutcome,
  type Pt,
  type Side,
} from "./geometry";
import { fibExtSpan, handlesOf, xAtLogical } from "./hit";
import type { Drawing, PositionSizing } from "./model";
import { placeLabel, shiftInto } from "./plot";
import { boxOf, channelLine, pitchforkLines, positionGeom, screenPts, type Rect, type View } from "./screen";
import { DASH_PATTERNS, DEFAULT_STAMP, fibColor, isSticker, styleOf } from "./tools";

type Ctx = CanvasRenderingContext2D;

export interface PaintState {
  selected: boolean;
  hovered: boolean;
}

const TEXT_SIZES = [12, 14, 17, 21];
/** Stamp sizes per size step: emoji glyphs, and the type size of word stickers. */
const EMOJI_SIZES = [20, 28, 38, 52];
const STICKER_SIZES = [11, 13, 16, 20];
/** Color emoji faces on each platform, ahead of the UI font. */
const EMOJI_FONTS = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"';
const fontOf = (v: View, size: number, weight = 600) => `${weight} ${size}px ${v.palette.fontFamily}`;
const sign = (n: number) => (n >= 0 ? "+" : "−");

/** Paints one drawing (and its handles when selected or hovered). */
export function paintDrawing(ctx: Ctx, d: Drawing, v: View, s: PaintState) {
  const st = styleOf(d, v.palette);
  ctx.strokeStyle = st.color;
  ctx.fillStyle = st.color;
  ctx.lineWidth = st.width + (s.selected ? 0.5 : 0);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.setLineDash(DASH_PATTERNS[st.dash]);
  v.boxes.delete(d.id);
  PAINTERS[d.type](ctx, d, v, s);
  ctx.setLineDash([]);
  if (s.selected || s.hovered) for (const h of handlesOf(d, v)) handle(ctx, h.pt, st.color, v);
}

/** The Dot pointer style: a small dot with a halo at the pointer, in the chart's text color. */
export function paintPointerDot(ctx: Ctx, p: Pt, v: View) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
  ctx.fillStyle = v.palette.text;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = withAlpha(v.palette.bg, 0.8);
  ctx.stroke();
  ctx.restore();
}

type Painter = (ctx: Ctx, d: Drawing, v: View, s: PaintState) => void;

const seg = (ctx: Ctx, s: [Pt, Pt] | null) => s && line(ctx, s[0].x, s[0].y, s[1].x, s[1].y);

/** Paints with the screen points of a drawing, skipping it while any point is off the data. */
const withPts = (fn: (ctx: Ctx, pts: Pt[], d: Drawing, v: View, s: PaintState) => void): Painter => (ctx, d, v, s) => {
  const pts = screenPts(d, v);
  if (pts) fn(ctx, pts, d, v, s);
};

/** Optional caption of lines and shapes, above the midpoint of a-b. */
function label(ctx: Ctx, d: Drawing, v: View, at: Pt, align: CanvasTextAlign = "center") {
  if (!d.text) return;
  caption(ctx, d.text, at.x, at.y - 6, styleOf(d, v.palette).color, v, align, "bottom", 12, at.y);
}

/**
 * Outlined text. With `lineY` (the y of the line the text labels) it stays inside the plot: flipped
 * to the other side of its line near the top or bottom edge, slid in from the sides, and left out
 * when its line is out of the plot altogether.
 */
function caption(ctx: Ctx, text: string, x: number, y: number, color: string, v: View, align: CanvasTextAlign, baseline: CanvasTextBaseline, size = 12, lineY?: number) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = fontOf(v, size);
  if (lineY != null && (baseline === "top" || baseline === "bottom" || baseline === "middle")) {
    const spot = placeLabel({ x, y, lineY }, { w: ctx.measureText(text).width, h: size + 2 }, align, baseline, v.plot);
    if (!spot) {
      ctx.restore();
      return;
    }
    x = spot.x;
    y = spot.y;
    baseline = spot.baseline;
  }
  ctx.textAlign = align;
  ctx.textBaseline = baseline;
  ctx.lineWidth = 3;
  ctx.strokeStyle = v.palette.bg;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
  ctx.restore();
}

/** A rounded chip of centered lines; `y` is its top. Returns its rect. */
function chip(ctx: Ctx, lines: string[], cx: number, y: number, bg: string, fg: string, v: View): Rect {
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = fontOf(v, 11);
  const w = Math.max(...lines.map((t) => ctx.measureText(t).width)) + 16;
  const h = lines.length * 14 + 8;
  const shift = shiftInto({ x: cx - w / 2, y, w, h }, v.plot);
  cx += shift.dx;
  y += shift.dy;
  const r = { x: cx - w / 2, y, w, h };
  ctx.fillStyle = bg;
  roundRect(ctx, r.x, r.y, r.w, r.h, 5);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((t, i) => ctx.fillText(t, cx, y + 11 + i * 14));
  ctx.restore();
  return r;
}

function wrap(ctx: Ctx, text: string, maxW: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let cur = "";
    for (const word of para.split(/\s+/)) {
      const next = cur ? `${cur} ${word}` : word;
      if (cur && ctx.measureText(next).width > maxW) {
        out.push(cur);
        cur = word;
      } else cur = next;
    }
    out.push(cur);
  }
  return out;
}

function handle(ctx: Ctx, p: Pt, color: string, v: View) {
  ctx.save();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
  ctx.fillStyle = v.palette.bg;
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = color;
  ctx.stroke();
  ctx.restore();
}

function fillPoly(ctx: Ctx, pts: Pt[], color: string, alpha: number) {
  if (alpha <= 0) return;
  ctx.save();
  ctx.fillStyle = withAlpha(color, alpha);
  polyline(ctx, pts, true);
  ctx.fill();
  ctx.restore();
}

const mid = (a: Pt, b: Pt): Pt => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** What a range or measure line knows about the move between its two anchors. */
export interface MoveStats {
  dp: number;
  pct: number;
  ticks: number | null;
  bars: number;
  seconds: number;
  volume: number;
}

function moveStats(d: Drawing, v: View): MoveStats {
  const [a, b] = d.points;
  const dp = b.price - a.price;
  const la = v.logical(a.time);
  const lb = v.logical(b.time);
  return {
    dp,
    pct: a.price ? (dp / a.price) * 100 : 0,
    ticks: ticksBetween(a.price, b.price, v.tick),
    bars: la != null && lb != null ? Math.round(lb - la) : 0,
    seconds: b.time - a.time,
    volume: volumeBetween(v, a.time, b.time),
  };
}

/** The price line of a move: change with its Δ label, percent and ticks. */
export const priceMoveText = (s: MoveStats, format: (p: number) => string) =>
  `Δ ${sign(s.dp)}${format(Math.abs(s.dp))} (${sign(s.pct)}${Math.abs(s.pct).toFixed(2)}%)${tickText(s.ticks)}`;

/** The time line of a move: bars and duration, each with its unit. */
export const timeMoveText = (s: MoveStats) => `${Math.abs(s.bars).toLocaleString("en-US")} ${Math.abs(s.bars) === 1 ? "bar" : "bars"} · ${formatDuration(s.seconds)}`;

/** Lines of a range's stats chip: every number carries a unit or label. */
export function rangeLines(mode: "price" | "date" | "both", s: MoveStats, format: (p: number) => string): string[] {
  const vol = `Vol ${compact(s.volume)}`;
  if (mode === "price") return [priceMoveText(s, format)];
  if (mode === "date") return [timeMoveText(s), vol];
  return [priceMoveText(s, format), timeMoveText(s), vol];
}

function volumeBetween(v: View, t1: number, t2: number) {
  const from = Math.min(t1, t2);
  const to = Math.max(t1, t2);
  let sum = 0;
  for (const c of v.candles) if (c.time >= from && c.time <= to) sum += c.volume;
  return sum;
}

function paintFibLevels(ctx: Ctx, v: View, levels: number[], priceAt: (level: number) => number, left: number, right: number) {
  const ys = levels.map((level) => v.y(priceAt(level)));
  ctx.save();
  ctx.setLineDash([]);
  ys.forEach((y, i) => {
    const next = ys[i + 1];
    if (y == null || next == null) return;
    ctx.fillStyle = withAlpha(fibColor(v.palette, i + 1), 0.08);
    ctx.fillRect(left, Math.min(y, next), right - left, Math.abs(next - y));
  });
  ys.forEach((y, i) => {
    if (y == null) return;
    const color = fibColor(v.palette, i);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    line(ctx, left, y, right, y);
    caption(ctx, `${levels[i]} (${v.format(priceAt(levels[i]))})`, left + 4, y - 2, color, v, "left", "bottom", 11, y);
  });
  ctx.restore();
}

function dashedGuide(ctx: Ctx, pts: Pt[], v: View) {
  ctx.save();
  ctx.strokeStyle = withAlpha(v.palette.muted, 0.8);
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 4]);
  polyline(ctx, pts);
  ctx.stroke();
  ctx.restore();
}

/** Price, date or date-and-price range: a tinted box, arrows and a stats chip. */
function paintRange(ctx: Ctx, d: Drawing, v: View, pts: Pt[], mode: "price" | "date" | "both") {
  const [a, b] = pts;
  const m = moveStats(d, v);
  const up = m.dp >= 0;
  const color = d.color ? styleOf(d, v.palette).color : mode === "date" ? v.palette.line : up ? v.palette.up : v.palette.down;
  const r = boxOf(a, b);
  ctx.save();
  ctx.setLineDash([]);
  ctx.fillStyle = withAlpha(color, 0.16);
  ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 1.5;
  const c = mid(a, b);
  if (mode !== "date" && r.h > 12) {
    line(ctx, c.x, a.y, c.x, b.y);
    arrowHead(ctx, { x: c.x, y: a.y }, { x: c.x, y: b.y }, 6);
  }
  if (mode !== "price" && r.w > 12) {
    line(ctx, a.x, c.y, b.x, c.y);
    arrowHead(ctx, { x: a.x, y: c.y }, { x: b.x, y: c.y }, 6);
  }
  if (mode === "date") {
    line(ctx, a.x, r.y, a.x, r.y + r.h);
    line(ctx, b.x, r.y, b.x, r.y + r.h);
  } else if (mode === "price") {
    line(ctx, r.x, a.y, r.x + r.w, a.y);
    line(ctx, r.x, b.y, r.x + r.w, b.y);
  }
  ctx.restore();
  const lines = rangeLines(mode, m, v.format);
  const above = mode === "date" || up;
  const h = lines.length * 14 + 8;
  chip(ctx, lines, c.x, above ? r.y - h - 6 : r.y + r.h + 6, color, v.palette.onColor, v);
}

const tickText = (n: number | null) => (n == null ? "" : ` · ${n.toLocaleString("en-US")} ${n === 1 ? "tick" : "ticks"}`);
const signedMoney = (n: number) => `${sign(n)}${formatMoney(Math.abs(n))}`;

/** One row of the trade planner card: a spelled-out label and its figures. */
export interface PlannerRow {
  label: "Target" | "Stop" | "Qty" | "R:R" | "P&L" | "Fees";
  value: string;
  tone?: "up" | "down";
}

/**
 * The trade planner card: a title naming the side and entry, then Target and
 * Stop (distance in price, % and ticks, plus the money at stake), Qty, R:R and
 * P&L. Side and direction are always spelled out, never colour only.
 */
export function plannerCard(
  side: Side,
  p: { entry: number; target: number; stop: number },
  f: PlannerFigures,
  outcome: PositionOutcome,
  format: (price: number) => string,
  sizing?: PositionSizing,
  fee = 0,
): { title: string; rows: PlannerRow[] } {
  const dist = (n: number) => `${sign(n)}${format(Math.abs(n))}`;
  const pct = (n: number) => `${sign(n)}${Math.abs(n).toFixed(2)}%`;
  const open = outcome.price != null ? (outcome.price - p.entry) * (side === "long" ? 1 : -1) * f.qty - roundTripFee(p.entry, outcome.price, f.qty, fee) : 0;
  const pnl =
    outcome.status === "target"
      ? `Target hit ${signedMoney(f.rewardMoney)}`
      : outcome.status === "stop"
        ? `Stop hit ${signedMoney(-f.riskMoney)}`
        : outcome.status === "open"
          ? `Open ${signedMoney(open)}`
          : "Not started";
  const basis = sizing ? (sizing.mode === "pct" ? ` (${sizing.risk}% of ${formatMoney(sizing.account)})` : ` (risking ${formatMoney(sizing.risk)})`) : "";
  return {
    title: `${side === "long" ? "Long" : "Short"} from ${format(p.entry)}`,
    rows: [
      { label: "Target", value: `${format(p.target)}  ${dist(f.reward)} (${pct(f.rewardPct)})${tickText(f.rewardTicks)} · ${signedMoney(f.rewardMoney)}`, tone: "up" },
      { label: "Stop", value: `${format(p.stop)}  ${dist(-f.risk)} (${pct(-f.riskPct)})${tickText(f.riskTicks)} · ${signedMoney(-f.riskMoney)}`, tone: "down" },
      { label: "Qty", value: `${formatQty(f.qty)}${basis}` },
      { label: "R:R", value: f.rr == null ? "--" : f.rr.toFixed(2) },
      { label: "P&L", value: pnl },
      ...(fee > 0
        ? [{ label: "Fees" as const, value: `${fee}% per fill · ${formatMoney(f.feeAtTarget)} at target · ${formatMoney(f.feeAtStop)} at stop` }]
        : []),
    ],
  };
}

const CARD_PAD = 8;
const CARD_ROW = 15;

/** The planner card on the glass surface, beside the entry handle (flips left near the right edge). */
function paintPlannerCard(ctx: Ctx, card: { title: string; rows: PlannerRow[] }, v: View, at: Pt): Rect {
  const { palette } = v;
  ctx.save();
  ctx.setLineDash([]);
  ctx.font = `700 11px ${palette.fontFamily}`;
  const titleW = ctx.measureText(card.title).width;
  ctx.font = `600 11px ${palette.fontFamily}`;
  const labelW = Math.max(...card.rows.map((r) => ctx.measureText(r.label).width));
  ctx.font = `500 11px ${palette.monoFamily}`;
  const valueW = Math.max(...card.rows.map((r) => ctx.measureText(r.value).width));
  const w = Math.max(titleW, labelW + 12 + valueW) + CARD_PAD * 2 + 6;
  const h = CARD_PAD * 2 + CARD_ROW * (card.rows.length + 1) + 2;
  let x = at.x + 12;
  if (x + w > v.plot.x + v.plot.w - 4) x = Math.max(v.plot.x + 4, at.x - 12 - w);
  const y = Math.max(v.plot.y + 4, Math.min(at.y - h / 2, v.plot.y + v.plot.h - h - 4));
  const r = { x, y, w, h };

  ctx.fillStyle = palette.card;
  ctx.strokeStyle = palette.cardBorder;
  ctx.lineWidth = 1;
  roundRect(ctx, x, y, w, h, 8);
  ctx.fill();
  ctx.stroke();

  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = `700 11px ${palette.fontFamily}`;
  ctx.fillStyle = palette.text;
  ctx.fillText(card.title, x + CARD_PAD, y + CARD_PAD + CARD_ROW / 2);
  card.rows.forEach((row, i) => {
    const ry = y + CARD_PAD + CARD_ROW * (i + 1.5) + 2;
    const lx = x + CARD_PAD + 6;
    if (row.tone) {
      // A short bar in the zone colour next to the word; the word itself carries the meaning.
      ctx.fillStyle = row.tone === "up" ? palette.up : palette.down;
      ctx.fillRect(x + CARD_PAD, ry - 5, 2.5, 10);
    }
    ctx.font = `600 11px ${palette.fontFamily}`;
    ctx.fillStyle = palette.muted;
    ctx.fillText(row.label, lx, ry);
    ctx.font = `500 11px ${palette.monoFamily}`;
    ctx.fillStyle = palette.text;
    ctx.fillText(row.value, lx + labelW + 12, ry);
  });
  ctx.restore();
  return r;
}

function paintPosition(ctx: Ctx, d: Drawing, v: View, s: PaintState) {
  const g = positionGeom(d, v);
  if (!g || d.points.length < 3) return;
  const side = d.type === "long" ? "long" : "short";
  const [e, t, sl] = d.points;
  const { up, down } = v.palette;
  const width = Math.max(1, g.right - g.left);
  ctx.save();
  ctx.setLineDash([]);
  ctx.fillStyle = withAlpha(up, 0.16);
  ctx.fillRect(g.left, Math.min(g.yEntry, g.yTarget), width, Math.abs(g.yTarget - g.yEntry));
  ctx.fillStyle = withAlpha(down, 0.16);
  ctx.fillRect(g.left, Math.min(g.yEntry, g.yStop), width, Math.abs(g.yStop - g.yEntry));

  const outcome = positionOutcome(v.candles, side, e.time, t.time, t.price, sl.price);
  if (outcome.status !== "pending" && outcome.price != null && outcome.time != null) {
    // Shade the part of the trade already played out, up to the hit or the last bar.
    const xNow = Math.min(g.right, v.x(outcome.time) ?? g.right);
    const yNow = v.y(outcome.price);
    if (yNow != null) {
      const win = side === "long" ? outcome.price >= e.price : outcome.price <= e.price;
      ctx.fillStyle = withAlpha(win ? up : down, 0.22);
      ctx.fillRect(g.left, Math.min(g.yEntry, yNow), Math.max(0, xNow - g.left), Math.abs(yNow - g.yEntry));
      ctx.strokeStyle = win ? up : down;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      line(ctx, g.left, g.yEntry, xNow, yNow);
      ctx.setLineDash([]);
    }
  }
  ctx.strokeStyle = v.palette.text;
  ctx.lineWidth = s.selected ? 1.5 : 1;
  line(ctx, g.left, g.yEntry, g.right, g.yEntry);
  ctx.strokeStyle = up;
  line(ctx, g.left, g.yTarget, g.right, g.yTarget);
  ctx.strokeStyle = down;
  line(ctx, g.left, g.yStop, g.right, g.yStop);
  ctx.restore();

  // Zone names at the far edge, so the zones read without colour.
  const targetAbove = g.yTarget < g.yStop;
  caption(ctx, "Target", g.right - 4, g.yTarget + (targetAbove ? 3 : -3), up, v, "right", targetAbove ? "top" : "bottom", 10);
  caption(ctx, "Stop", g.right - 4, g.yStop + (targetAbove ? -3 : 3), down, v, "right", targetAbove ? "bottom" : "top", 10);

  const f = plannerFigures(side, e.price, t.price, sl.price, { qty: d.qty, sizing: d.sizing, tick: v.tick, fee: d.fee, qtyDecimals: d.qtyDecimals });
  const card = plannerCard(side, { entry: e.price, target: t.price, stop: sl.price }, f, outcome, v.format, d.sizing, d.fee);
  v.boxes.set(d.id, paintPlannerCard(ctx, card, v, { x: g.xStart, y: g.yEntry }));
}

const PAINTERS: Record<Drawing["type"], Painter> = {
  trend: withPts((ctx, [a, b], d, v) => {
    line(ctx, a.x, a.y, b.x, b.y);
    label(ctx, d, v, mid(a, b));
  }),
  ray: withPts((ctx, [a, b], d, v) => {
    seg(ctx, clipLine(a, b, v.width, v.height, false, true));
    label(ctx, d, v, mid(a, b));
  }),
  extended: withPts((ctx, [a, b], d, v) => {
    seg(ctx, clipLine(a, b, v.width, v.height, true, true));
    label(ctx, d, v, mid(a, b));
  }),
  arrow: withPts((ctx, [a, b], d, v) => {
    line(ctx, a.x, a.y, b.x, b.y);
    ctx.setLineDash([]);
    arrowHead(ctx, a, b, 7 + styleOf(d, v.palette).width * 2);
    label(ctx, d, v, mid(a, b));
  }),
  info: withPts((ctx, [a, b], d, v) => {
    line(ctx, a.x, a.y, b.x, b.y);
    const m = moveStats(d, v);
    const angle = (Math.atan2(a.y - b.y, b.x - a.x) * 180) / Math.PI;
    const lines = [priceMoveText(m, v.format), timeMoveText(m), `Angle ${angle.toFixed(1)}°`];
    const h = lines.length * 14 + 8;
    const below = b.y >= a.y;
    v.boxes.set(d.id, chip(ctx, lines, b.x, below ? b.y + 10 : b.y - h - 10, withAlpha(v.palette.bg, 0.92), styleOf(d, v.palette).color, v));
  }),
  hline: (ctx, d, v) => {
    const y = v.y(d.points[0].price);
    if (y == null) return;
    line(ctx, 0, y, v.width, y);
    label(ctx, d, v, { x: 8, y }, "left");
  },
  hray: withPts((ctx, [a], d, v) => {
    line(ctx, a.x, a.y, v.width, a.y);
    label(ctx, d, v, { x: a.x + 6, y: a.y }, "left");
  }),
  vline: (ctx, d, v) => {
    const x = v.x(d.points[0].time);
    if (x == null) return;
    line(ctx, x, 0, x, v.height);
    if (d.text) caption(ctx, d.text, x + 6, v.plot.y + 8, styleOf(d, v.palette).color, v, "left", "top");
  },
  cross: withPts((ctx, [a], _d, v) => {
    line(ctx, 0, a.y, v.width, a.y);
    line(ctx, a.x, 0, a.x, v.height);
  }),
  channel: withPts((ctx, [a, b], d, v) => {
    const st = styleOf(d, v.palette);
    const par = channelLine(d, v, 1);
    if (!par) {
      line(ctx, a.x, a.y, b.x, b.y);
      return;
    }
    fillPoly(ctx, [a, b, par[1], par[0]], st.color, st.fill);
    line(ctx, a.x, a.y, b.x, b.y);
    seg(ctx, par);
    ctx.save();
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = withAlpha(st.color, 0.7);
    seg(ctx, channelLine(d, v, 0.5));
    ctx.restore();
    label(ctx, d, v, mid(a, b));
  }),
  pitchfork: withPts((ctx, pts, d, v) => {
    if (pts.length < 3) {
      line(ctx, pts[0].x, pts[0].y, pts[1].x, pts[1].y);
      return;
    }
    const st = styleOf(d, v.palette);
    const f = pitchforkLines(pts, v);
    if (f.upper && f.lower) fillPoly(ctx, [f.upper[0], f.upper[1], f.lower[1], f.lower[0]], st.color, st.fill);
    seg(ctx, f.median);
    seg(ctx, f.upper);
    seg(ctx, f.lower);
    line(ctx, pts[1].x, pts[1].y, pts[2].x, pts[2].y);
  }),
  fib: withPts((ctx, [a, b], d, v) => {
    const [pa, pb] = d.points;
    paintFibLevels(ctx, v, FIB_RETRACEMENT, (l) => fibPrice(pa, pb, l), Math.min(a.x, b.x), Math.max(a.x, b.x));
    dashedGuide(ctx, [a, b], v);
  }),
  fibExt: withPts((ctx, pts, d, v) => {
    dashedGuide(ctx, pts, v);
    if (pts.length < 3) return;
    const [pa, pb, pc] = d.points;
    const span = fibExtSpan(pts);
    paintFibLevels(ctx, v, FIB_EXTENSION, (l) => fibExtensionPrice(pa, pb, pc, l), span.left, span.right);
  }),
  fibChannel: withPts((ctx, [a, b], d, v) => {
    if (d.points.length < 3) {
      line(ctx, a.x, a.y, b.x, b.y);
      return;
    }
    const lines = FIB_CHANNEL.map((k) => channelLine(d, v, k));
    ctx.save();
    ctx.setLineDash([]);
    lines.forEach((l, i) => {
      const next = lines[i + 1];
      if (l && next) fillPoly(ctx, [l[0], l[1], next[1], next[0]], fibColor(v.palette, i + 1), 0.07);
    });
    lines.forEach((l, i) => {
      if (!l) return;
      const color = fibColor(v.palette, i);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      seg(ctx, l);
      caption(ctx, String(FIB_CHANNEL[i]), l[0].x - 4, l[0].y, color, v, "right", "middle", 11, l[0].y);
    });
    ctx.restore();
  }),
  fibTime: (ctx, d, v) => {
    const la = v.logical(d.points[0].time);
    const lb = d.points[1] ? v.logical(d.points[1].time) : la;
    if (la == null || lb == null) return;
    fibTimeZones(la, lb).forEach((l, i) => {
      const x = xAtLogical(v, l);
      if (x == null || x < -2 || x > v.width + 2) return;
      line(ctx, x, 0, x, v.height);
      caption(ctx, String(FIB_SEQUENCE[i]), x + 4, v.plot.y + 8, styleOf(d, v.palette).color, v, "left", "top", 11);
    });
  },
  gannFan: withPts((ctx, [a, b], d, v) => {
    const color = styleOf(d, v.palette).color;
    for (const g of gannPoints(a, b)) {
      const s = clipLine(a, g.to, v.width, v.height, false, true);
      if (!s) continue;
      ctx.save();
      ctx.globalAlpha *= g.label === "1×1" ? 1 : 0.7;
      seg(ctx, s);
      ctx.restore();
      const t = 0.85;
      caption(ctx, g.label, s[0].x + (s[1].x - s[0].x) * t, s[0].y + (s[1].y - s[0].y) * t, color, v, "left", "bottom", 10);
    }
  }),
  rect: withPts((ctx, [a, b], d, v) => {
    const st = styleOf(d, v.palette);
    const r = boxOf(a, b);
    if (st.fill > 0) {
      ctx.save();
      ctx.fillStyle = withAlpha(st.color, st.fill);
      ctx.fillRect(r.x, r.y, r.w, r.h);
      ctx.restore();
    }
    ctx.strokeRect(r.x, r.y, r.w, r.h);
    if (d.text) caption(ctx, d.text, r.x + 6, r.y + 6, st.color, v, "left", "top");
  }),
  ellipse: withPts((ctx, [a, b], d, v) => {
    const st = styleOf(d, v.palette);
    const c = mid(a, b);
    ctx.beginPath();
    ctx.ellipse(c.x, c.y, Math.abs(b.x - a.x) / 2, Math.abs(b.y - a.y) / 2, 0, 0, Math.PI * 2);
    if (st.fill > 0) {
      ctx.save();
      ctx.fillStyle = withAlpha(st.color, st.fill);
      ctx.fill();
      ctx.restore();
    }
    ctx.stroke();
    if (d.text) caption(ctx, d.text, c.x, c.y, st.color, v, "center", "middle");
  }),
  triangle: withPts((ctx, pts, d, v) => {
    const st = styleOf(d, v.palette);
    if (pts.length === 3) fillPoly(ctx, pts, st.color, st.fill);
    polyline(ctx, pts, pts.length === 3);
    ctx.stroke();
    if (d.text && pts.length === 3) caption(ctx, d.text, (pts[0].x + pts[1].x + pts[2].x) / 3, (pts[0].y + pts[1].y + pts[2].y) / 3, st.color, v, "center", "middle");
  }),
  path: withPts((ctx, pts) => {
    polyline(ctx, pts);
    ctx.stroke();
  }),
  brush: withPts((ctx, pts) => {
    polyline(ctx, pts);
    ctx.stroke();
  }),
  highlighter: withPts((ctx, pts, d, v) => {
    ctx.save();
    ctx.globalAlpha *= 0.35;
    ctx.setLineDash([]);
    ctx.lineWidth = styleOf(d, v.palette).width * 4;
    polyline(ctx, pts);
    ctx.stroke();
    ctx.restore();
  }),
  text: withPts((ctx, [a], d, v, s) => {
    const st = styleOf(d, v.palette);
    const size = TEXT_SIZES[Math.min(3, Math.max(0, Math.round(st.width) - 1))];
    ctx.font = fontOf(v, size, 600);
    const lines = (d.text ?? "").split("\n");
    const w = Math.max(...lines.map((t) => ctx.measureText(t).width));
    const lh = size * 1.3;
    lines.forEach((t, i) => caption(ctx, t, a.x, a.y + i * lh, st.color, v, "left", "middle", size));
    const box = { x: a.x - 4, y: a.y - lh / 2 - 2, w: w + 8, h: lh * lines.length + 4 };
    v.boxes.set(d.id, box);
    if (s.selected || s.hovered) {
      ctx.save();
      ctx.strokeStyle = withAlpha(st.color, 0.6);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      ctx.restore();
    }
  }),
  callout: withPts((ctx, pts, d, v) => {
    const st = styleOf(d, v.palette);
    const a = pts[0];
    const b = pts[1] ?? { x: a.x + 40, y: a.y - 40 };
    ctx.save();
    ctx.setLineDash([]);
    ctx.font = fontOf(v, 12);
    const lines = wrap(ctx, d.text || "Callout", 220);
    const w = Math.max(...lines.map((t) => ctx.measureText(t).width)) + 20;
    const h = lines.length * 16 + 12;
    const r = { x: b.x, y: b.y - h / 2, w, h };
    ctx.lineWidth = 1.5;
    line(ctx, a.x, a.y, Math.max(r.x, Math.min(a.x, r.x + r.w)), Math.max(r.y, Math.min(a.y, r.y + r.h)));
    ctx.beginPath();
    ctx.arc(a.x, a.y, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = withAlpha(st.color, Math.max(0.15, st.fill));
    roundRect(ctx, r.x, r.y, r.w, r.h, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = st.fill >= 0.5 ? v.palette.onColor : v.palette.text;
    ctx.textBaseline = "middle";
    lines.forEach((t, i) => ctx.fillText(t, r.x + 10, r.y + 14 + i * 16));
    ctx.restore();
    v.boxes.set(d.id, r);
  }),
  priceLabel: withPts((ctx, [a], d, v) => {
    const text = `${d.text ? `${d.text}  ` : ""}${v.format(d.points[0].price)}`;
    ctx.save();
    ctx.setLineDash([]);
    ctx.font = fontOf(v, 11);
    const w = ctx.measureText(text).width + 14;
    const r = { x: a.x + 8, y: a.y - 20, w, h: 20 };
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(r.x + 4, r.y + r.h);
    ctx.lineTo(r.x + 12, r.y + r.h);
    ctx.closePath();
    ctx.fill();
    roundRect(ctx, r.x, r.y, r.w, r.h, 5);
    ctx.fill();
    ctx.fillStyle = v.palette.onColor;
    ctx.textBaseline = "middle";
    ctx.fillText(text, r.x + 7, r.y + r.h / 2 + 0.5);
    ctx.restore();
    v.boxes.set(d.id, { x: a.x - 4, y: r.y, w: r.w + 12, h: r.h + 6 });
  }),
  note: withPts((ctx, [a], d, v, s) => {
    const st = styleOf(d, v.palette);
    ctx.save();
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.arc(a.x, a.y, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = v.palette.onColor;
    ctx.lineWidth = 1.5;
    for (const dy of [-3, 0, 3]) line(ctx, a.x - 4, a.y + dy, a.x + (dy === 3 ? 1 : 4), a.y + dy);
    ctx.restore();
    v.boxes.set(d.id, { x: a.x - 11, y: a.y - 11, w: 22, h: 22 });
    if (!(s.selected || s.hovered) || !d.text) return;
    ctx.save();
    ctx.font = fontOf(v, 12, 500);
    const lines = wrap(ctx, d.text, 240);
    const w = Math.max(...lines.map((t) => ctx.measureText(t).width)) + 20;
    const h = lines.length * 16 + 12;
    const x = Math.min(Math.max(4, a.x - w / 2), v.width - w - 4);
    const y = a.y - 16 - h;
    ctx.fillStyle = withAlpha(v.palette.bg, 0.96);
    ctx.strokeStyle = st.color;
    ctx.lineWidth = 1;
    roundRect(ctx, x, y, w, h, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = v.palette.text;
    ctx.textBaseline = "middle";
    lines.forEach((t, i) => ctx.fillText(t, x + 10, y + 14 + i * 16));
    ctx.restore();
  }),
  stamp: withPts((ctx, [a], d, v, s) => {
    const st = styleOf(d, v.palette);
    const text = d.text || DEFAULT_STAMP;
    const step = Math.min(3, Math.max(0, Math.round(st.width) - 1));
    let box: Rect;
    ctx.save();
    ctx.setLineDash([]);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (isSticker(text)) {
      // A word sticker: a filled pill in the drawing color with the word on it.
      const size = STICKER_SIZES[step];
      ctx.font = fontOf(v, size, 700);
      const w = ctx.measureText(text).width + size * 1.4;
      const h = Math.round(size * 1.9);
      box = { x: a.x - w / 2, y: a.y - h / 2, w, h };
      ctx.fillStyle = st.color;
      roundRect(ctx, box.x, box.y, box.w, box.h, h / 2);
      ctx.fill();
      ctx.fillStyle = v.palette.onColor;
      ctx.fillText(text, a.x, a.y + 0.5);
    } else {
      const size = EMOJI_SIZES[step];
      ctx.font = `${size}px ${EMOJI_FONTS}, ${v.palette.fontFamily}`;
      ctx.fillText(text, a.x, a.y);
      box = { x: a.x - size * 0.65, y: a.y - size * 0.65, w: size * 1.3, h: size * 1.3 };
    }
    ctx.restore();
    v.boxes.set(d.id, box);
    if (s.selected || s.hovered) {
      ctx.save();
      ctx.strokeStyle = withAlpha(st.color, 0.6);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.strokeRect(box.x - 2, box.y - 2, box.w + 4, box.h + 4);
      ctx.restore();
    }
  }),
  priceRange: withPts((ctx, pts, d, v) => paintRange(ctx, d, v, pts, "price")),
  dateRange: withPts((ctx, pts, d, v) => paintRange(ctx, d, v, pts, "date")),
  measure: withPts((ctx, pts, d, v) => paintRange(ctx, d, v, pts, "both")),
  long: paintPosition,
  short: paintPosition,
};
