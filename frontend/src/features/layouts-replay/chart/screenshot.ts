import type { IChartApi } from "lightweight-charts";
import { drawBrandMark } from "@/components/shell/brandGeometry";
import { chartPalette } from "@/lib/theme";
import type { Candle, Interval } from "@/lib/types";
import { WORDMARK, captionFor, captureFileName } from "./caption";

export interface Shot {
  chart: IChartApi;
  symbol: string;
  interval: Interval;
  /** Candles on screen (live or rewound); the newest one fills the footer's OHLC legend. */
  candles?: () => readonly Candle[];
  /** Where the cell sits in the composed image, in CSS pixels (layout screenshots). */
  rect?: { x: number; y: number; width: number; height: number };
}

/**
 * Canvas primitives that are only there while the user works (the Rewind start picker's line and
 * veil) listen here and hide while a capture is taken. takeScreenshot redraws a chart that has a
 * pending update, so a primitive that hides and requests an update is left out of the image.
 */
const captureListeners = new Set<(capturing: boolean) => void>();
let capturing = false;

export const isCapturing = () => capturing;

export function onCapture(fn: (capturing: boolean) => void): () => void {
  captureListeners.add(fn);
  return () => {
    captureListeners.delete(fn);
  };
}

/** Runs `take` with every transient primitive hidden, then shows them again. */
export function withoutTransients<T>(take: () => T): T {
  capturing = true;
  captureListeners.forEach((fn) => fn(true));
  try {
    return take();
  } finally {
    capturing = false;
    captureListeners.forEach((fn) => fn(false));
  }
}

/** Footer band under each chart, in CSS pixels: two text rows. */
const FOOTER = 42;
const GAP = 12;
/** The Cut D mark at the left of each footer (small cut), spanning both text rows. */
const MARK = 26;

let monoFont: string | null = null;
const mono = () =>
  (monoFont ??= getComputedStyle(document.documentElement).getPropertyValue("--font-mono-stack").trim() || "ui-monospace, Menlo, Consolas, monospace");

/** Text cut with an ellipsis to fit `max` pixels. */
function fit(ctx: CanvasRenderingContext2D, text: string, max: number): string {
  if (max <= 0) return "";
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(`${s}…`).width > max) s = s.slice(0, -1);
  return `${s}…`;
}

/**
 * Renders charts (one, or a whole layout at their on-screen positions) into a single PNG. Each
 * chart gets a footer: our logo and wordmark, symbol and timeframe, the newest bar's OHLC, the capture time
 * in UTC (the time axis' zone). Transient UI (crosshair, menus,
 * toasts, the go-to marker, the Rewind start picker) is not part of the capture.
 */
export function composeShots(shots: readonly Shot[], nowMs = Date.now()): HTMLCanvasElement {
  const C = chartPalette();
  const dpr = window.devicePixelRatio || 1;
  const images = withoutTransients(() => shots.map((s) => ({ s, img: s.chart.takeScreenshot(true, false) })));
  const rects = images.map(({ s, img }) => s.rect ?? { x: 0, y: 0, width: img.width / dpr, height: img.height / dpr });
  // Each grid row moves down by the footer bands of the rows above it.
  const rows = [...new Set(rects.map((r) => Math.round(r.y)))].sort((a, b) => a - b);
  const boxes = rects.map((r) => ({ ...r, y: r.y + rows.indexOf(Math.round(r.y)) * FOOTER }));
  const width = Math.max(...boxes.map((b) => b.x + b.width));
  const height = Math.max(...boxes.map((b) => b.y + b.height + FOOTER));

  const out = document.createElement("canvas");
  out.width = Math.round(width * dpr);
  out.height = Math.round(height * dpr);
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");
  ctx.scale(dpr, dpr);
  ctx.fillStyle = C.border;
  ctx.fillRect(0, 0, width, height);

  images.forEach(({ s, img }, i) => {
    const b = boxes[i];
    const cap = captionFor(s.symbol, s.interval, s.candles?.() ?? [], nowMs);
    ctx.fillStyle = C.bg;
    ctx.fillRect(b.x, b.y, b.width, b.height + FOOTER);
    ctx.drawImage(img, b.x, b.y, b.width, b.height);

    const top = b.y + b.height;
    ctx.fillStyle = C.grid;
    ctx.fillRect(b.x, top, b.width, 1);
    const row1 = top + 14;
    const row2 = top + 30;
    // Logo mark, then the text columns start after it (charts narrower than ~200 px skip the mark).
    const withMark = b.width >= 200;
    if (withMark) drawBrandMark(ctx, b.x + GAP, top + (FOOTER - MARK) / 2, MARK);
    const inset = withMark ? MARK + 10 : 0;
    const left = b.x + GAP + inset;
    const right = b.x + b.width - GAP;
    ctx.textBaseline = "middle";

    // Right column first, so the left one knows how much room is left.
    ctx.textAlign = "right";
    ctx.font = `500 11px ${mono()}`;
    ctx.fillStyle = C.muted;
    const when = fit(ctx, cap.when, b.width / 2 - GAP);
    ctx.fillText(when, right, row1);
    const whenW = ctx.measureText(when).width;
    ctx.font = `500 10px ${C.fontFamily}`;
    const credit = fit(ctx, cap.credit, b.width / 2 - GAP);
    ctx.fillText(credit, right, row2);
    const creditW = ctx.measureText(credit).width;

    ctx.textAlign = "left";
    ctx.font = `700 12px ${C.fontFamily}`;
    ctx.fillStyle = C.text;
    const mark = fit(ctx, WORDMARK, b.width - inset - whenW - GAP * 3);
    ctx.fillText(mark, left, row1);
    const markW = ctx.measureText(mark).width;
    ctx.font = `600 12px ${C.fontFamily}`;
    ctx.fillText(fit(ctx, cap.title, b.width - inset - whenW - markW - GAP * 4), left + markW + 8, row1);
    ctx.font = `500 10px ${mono()}`;
    ctx.fillStyle = C.muted;
    ctx.fillText(fit(ctx, cap.legend, b.width - inset - creditW - GAP * 3), left, row2);
  });
  return out;
}

export function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the image"))), "image/png"));
}

/** Downloads as `<prefix>_YYYY-MM-DD_HH-mm-ss.png` (UTC). */
export async function downloadPng(canvas: HTMLCanvasElement, prefix: string) {
  const url = URL.createObjectURL(await toBlob(canvas));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${captureFileName(prefix, Date.now())}.png`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyPng(canvas: HTMLCanvasElement) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("This browser can't copy images; use Download instead");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": toBlob(canvas) })]);
}
