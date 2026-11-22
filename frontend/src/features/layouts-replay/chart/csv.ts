/** CSV export of the bars on screen (pure, unit tested). */
import type { Candle } from "../../../lib/types";

/** The candles inside a visible logical range (bar indices; fractional edges are partly visible bars). */
export function visibleBars(candles: readonly Candle[], range: { from: number; to: number } | null): Candle[] {
  if (!range || candles.length === 0) return [];
  const a = Math.max(0, Math.ceil(range.from - 0.5));
  const b = Math.min(candles.length - 1, Math.floor(range.to + 0.5));
  return a > b ? [] : candles.slice(a, b + 1);
}

const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(".000Z", "Z");

/** Plain numbers (no thousands separators, float noise trimmed), so spreadsheets read them as numbers. */
const num = (n: number) => (Number.isFinite(n) ? String(Number(n.toPrecision(15))) : "");

/** "time_utc,open,high,low,close,volume" then one row per bar, oldest first. */
export function barsToCsv(bars: readonly Candle[]): string {
  const rows = bars.map((b) => [iso(b.time), num(b.open), num(b.high), num(b.low), num(b.close), num(b.volume)].join(","));
  return ["time_utc,open,high,low,close,volume", ...rows].join("\r\n") + "\r\n";
}

export function downloadText(text: string, fileName: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
