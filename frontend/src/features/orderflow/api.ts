import { apiRequest } from "@/lib/api";
import type { Interval } from "@/lib/types";
import type { DeltaBar, FootprintMessage, FootprintResponse, HeatmapMessage, HeatmapResponse } from "./types";

const since = (ms?: number) => (ms != null ? `&since=${Math.max(0, Math.floor(ms))}` : "");

export const fetchHeatmap = (symbol: string, sinceMs?: number, signal?: AbortSignal) =>
  apiRequest<HeatmapResponse>(`/api/orderflow/heatmap?symbol=${encodeURIComponent(symbol)}${since(sinceMs)}`, { signal });

export const fetchFootprint = (symbol: string, sinceMs?: number, signal?: AbortSignal) =>
  apiRequest<FootprintResponse>(`/api/orderflow/footprint?symbol=${encodeURIComponent(symbol)}${since(sinceMs)}`, { signal });

export interface DeltaQuery {
  limit: number;
  /** Unix seconds; read forwards from this open time. */
  startTime?: number;
}

export function fetchDelta(symbol: string, interval: Interval, q: DeltaQuery, signal?: AbortSignal) {
  let qs = `symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=${q.limit}`;
  if (q.startTime != null) qs += `&startTime=${Math.max(0, Math.floor(q.startTime * 1000))}`;
  return apiRequest<DeltaBar[]>(`/api/orderflow/delta?${qs}`, { signal });
}

const isObject = (m: unknown): m is Record<string, unknown> => typeof m === "object" && m !== null;

export const isHeatmapMessage = (m: unknown): m is HeatmapMessage =>
  isObject(m) && m.type === "heatmap" && isObject(m.column) && Array.isArray(m.column.q);

export const isFootprintMessage = (m: unknown): m is FootprintMessage =>
  isObject(m) && m.type === "footprint" && Array.isArray(m.bars) && Array.isArray(m.large);

export const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
