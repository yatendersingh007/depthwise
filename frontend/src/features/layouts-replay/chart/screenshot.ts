import type { IChartApi } from "lightweight-charts";
import { chartPalette } from "@/lib/theme";
import { intervalLabel, type Interval } from "@/lib/types";

export interface Shot {
  chart: IChartApi;
  symbol: string;
  interval: Interval;
  /** Where the cell sits in the composed image, in CSS pixels (layout screenshots). */
  rect?: { x: number; y: number; width: number; height: number };
}

/** Caption band above each chart, in CSS pixels. */
const HEADER = 30;

const stamp = () => new Date().toISOString().slice(0, 16).replace("T", "_").replace(":", "");

/**
 * Renders charts (one, or a whole layout at their on-screen positions) into a
 * single PNG with a caption per chart: symbol, timeframe and capture time.
 */
export function composeShots(shots: readonly Shot[]): HTMLCanvasElement {
  const C = chartPalette();
  const dpr = window.devicePixelRatio || 1;
  const images = shots.map((s) => ({ s, img: s.chart.takeScreenshot(true, false) }));
  const rects = images.map(({ s, img }) => s.rect ?? { x: 0, y: 0, width: img.width / dpr, height: img.height / dpr });
  // Each grid row moves down by the caption bands of the rows above it.
  const rows = [...new Set(rects.map((r) => Math.round(r.y)))].sort((a, b) => a - b);
  const boxes = rects.map((r) => ({ ...r, y: r.y + rows.indexOf(Math.round(r.y)) * HEADER }));
  const width = Math.max(...boxes.map((b) => b.x + b.width));
  const height = Math.max(...boxes.map((b) => b.y + HEADER + b.height));

  const out = document.createElement("canvas");
  out.width = Math.round(width * dpr);
  out.height = Math.round(height * dpr);
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Canvas is not available");
  ctx.scale(dpr, dpr);
  ctx.fillStyle = C.border;
  ctx.fillRect(0, 0, width, height);

  const when = new Date().toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" });
  images.forEach(({ s, img }, i) => {
    const b = boxes[i];
    const top = b.y;
    ctx.fillStyle = C.bg;
    ctx.fillRect(b.x, top, b.width, HEADER + b.height);
    ctx.fillStyle = C.text;
    ctx.font = `600 13px ${C.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.fillText(`${s.symbol} · ${intervalLabel(s.interval)}`, b.x + 12, top + HEADER / 2);
    ctx.font = `500 11px ${C.fontFamily}`;
    ctx.fillStyle = C.muted;
    const w = ctx.measureText(when).width;
    ctx.fillText(when, b.x + b.width - w - 12, top + HEADER / 2);
    ctx.drawImage(img, b.x, top + HEADER, b.width, b.height);
  });
  return out;
}

export function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the image"))), "image/png"));
}

export async function downloadPng(canvas: HTMLCanvasElement, name: string) {
  const url = URL.createObjectURL(await toBlob(canvas));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}-${stamp()}.png`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyPng(canvas: HTMLCanvasElement) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("This browser can't copy images; use Download instead");
  await navigator.clipboard.write([new ClipboardItem({ "image/png": toBlob(canvas) })]);
}
