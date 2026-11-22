/**
 * Undo for view changes on a chart: date ranges, go-to jumps, custom ranges and timeframe
 * switches each push the view they replaced. Kept per chart cell and symbol, in memory only.
 */
import type { Interval } from "../../../lib/types";

/** A view to return to: timeframe and visible time span (unix seconds). */
export interface ViewEntry {
  interval: Interval;
  from: number;
  to: number;
}

export const MAX_VIEWS = 20;

/** Pushes `entry` unless it repeats the newest one; keeps the newest MAX_VIEWS. */
export function pushView(stack: readonly ViewEntry[], entry: ViewEntry, max = MAX_VIEWS): ViewEntry[] {
  const top = stack.at(-1);
  if (top && top.interval === entry.interval && Math.abs(top.from - entry.from) < 1 && Math.abs(top.to - entry.to) < 1) return stack.slice();
  return [...stack, entry].slice(-max);
}

const stacks = new Map<string, ViewEntry[]>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

export const viewKey = (cell: number, symbol: string) => `${cell}:${symbol}`;

export function recordView(key: string, entry: ViewEntry) {
  if (!(entry.to > entry.from)) return;
  stacks.set(key, pushView(stacks.get(key) ?? [], entry));
  emit();
}

/** Takes the newest saved view, or null when there is nothing to undo. */
export function popView(key: string): ViewEntry | null {
  const s = stacks.get(key);
  const top = s?.at(-1);
  if (!s || !top) return null;
  stacks.set(key, s.slice(0, -1));
  emit();
  return top;
}

export const viewDepth = (key: string) => stacks.get(key)?.length ?? 0;

export function subscribeViews(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
