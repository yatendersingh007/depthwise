import { fieldLabel, NUMERIC_FIELDS, type ColumnId } from "./screens";
import type { ScreenerRow } from "./types";

/** CSV export of the result table: the visible columns, in their visible order (pure). */

type Cell = string | number | null | undefined;

/** Header text and raw value of each column (numbers unformatted, so a spreadsheet can use them). */
function csvColumn(id: ColumnId): { header: string; value(row: ScreenerRow): Cell } {
  if (id === "spark") return { header: "24h hourly closes", value: (r) => r.spark.join(" ") };
  const label = fieldLabel(id);
  const unit = id in NUMERIC_FIELDS ? NUMERIC_FIELDS[id as keyof typeof NUMERIC_FIELDS].unit : undefined;
  // Volume and open interest are typed in millions in conditions but exported in full units.
  const header = id === "quoteVolume" ? `${label} (USDT)` : id === "openInterestUsd" ? `${label} (USD)` : unit ? `${label} (${unit})` : label;
  return { header, value: (r) => r[id] };
}

/** One CSV field (RFC 4180): quoted when it holds a comma, quote or line break. */
export function csvField(v: Cell): string {
  if (v == null || (typeof v === "number" && !Number.isFinite(v))) return "";
  const s = String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The rows as CSV: "Pair" first, then `columns` in order. Lines end with CRLF. */
export function toCsv(rows: readonly ScreenerRow[], columns: readonly ColumnId[]): string {
  const cols = columns.map(csvColumn);
  const lines = [["Pair", ...cols.map((c) => c.header)], ...rows.map((r) => [r.symbol, ...cols.map((c) => c.value(r))])];
  return lines.map((line) => line.map(csvField).join(",")).join("\r\n") + "\r\n";
}

/** "depthwise-scan-top-gainers-20261122-1405.csv" (UTC time). */
export function csvFileName(scanName: string, now: number): string {
  const slug = scanName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "scan";
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, "0");
  return `depthwise-scan-${slug}-${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}-${p(d.getUTCHours())}${p(d.getUTCMinutes())}.csv`;
}
