import { formatClock } from "@/lib/format";
import type { FootprintFeed, HeatmapFeed } from "./feeds";

export interface LayerStatus {
  tone: "loading" | "empty" | "ok" | "error";
  text: string;
}

export function formatSpan(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return "under a minute";
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
}

export function heatmapStatus(feed: HeatmapFeed | null): LayerStatus {
  if (!feed || feed.status === "loading") return { tone: "loading", text: "Loading order-book history…" };
  if (feed.status === "error") return { tone: "error", text: `Heatmap unavailable: ${feed.error ?? "unknown error"}` };
  const cols = feed.columns;
  if (cols.length === 0) return { tone: "empty", text: "Recording the order book; the first column appears within seconds." };
  return { tone: "ok", text: `${formatSpan(cols[cols.length - 1].t - cols[0].t + feed.bucketMs)} of depth history` };
}

export function footprintStatus(feed: FootprintFeed | null): LayerStatus {
  if (!feed || feed.status === "loading") return { tone: "loading", text: "Loading recent trades…" };
  if (feed.status === "error") return { tone: "error", text: `Trades unavailable: ${feed.error ?? "unknown error"}` };
  if (feed.bars.length === 0 || feed.coverageStart == null) return { tone: "empty", text: "Waiting for the first trades…" };
  return { tone: "ok", text: `Trades since ${formatClock(feed.coverageStart)}` };
}
