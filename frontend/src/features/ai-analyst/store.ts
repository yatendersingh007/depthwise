import { useSyncExternalStore } from "react";
import type { Candle, Interval } from "@/lib/types";

/** A chart range picked for the analyst; candles themselves are re-read by the server. */
export interface RangeSelection {
  symbol: string;
  interval: Interval;
  /** Open times (unix seconds) of the first and last bar. */
  from: number;
  to: number;
  bars: number;
  changePct: number;
  high: number;
  low: number;
}

/** A prompt another part of the UI (the chart hint) asks the copilot panel to send. */
export interface PromptRequest {
  id: number;
  prompt: string;
}

interface State {
  /** The range-select tool is armed. */
  selecting: boolean;
  selection: RangeSelection | null;
  request: PromptRequest | null;
}

/** The server reads at most this many bars of a range. */
export const MAX_RANGE_BARS = 1000;

let state: State = { selecting: false, selection: null, request: null };
const listeners = new Set<() => void>();
let nextRequest = 1;

function set(patch: Partial<State>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

export const useCopilotStore = () => useSyncExternalStore(subscribe, () => state, () => state);

/** Bumped by the panel chord (Alt+Y): the panel focuses its message box when it changes. */
let focusRequest = 0;
const focusListeners = new Set<() => void>();
export const requestComposerFocus = () => {
  focusRequest++;
  focusListeners.forEach((fn) => fn());
};
export const useComposerFocusRequest = () =>
  useSyncExternalStore(
    (fn) => {
      focusListeners.add(fn);
      return () => {
        focusListeners.delete(fn);
      };
    },
    () => focusRequest,
    () => 0,
  );

/** Where focus was before the chord moved it into the panel; Escape or the chord again returns there. */
let returnTarget: HTMLElement | null = null;
export const rememberReturnFocus = (el: Element | null) => {
  returnTarget = el instanceof HTMLElement && el !== document.body ? el : null;
};
/** Moves focus back out of the panel: to where it came from, or else to the chart grid. */
export function leavePanel() {
  const target = returnTarget?.isConnected ? returnTarget : document.getElementById("charts");
  returnTarget = null;
  if (target) target.focus();
  else (document.activeElement as HTMLElement | null)?.blur();
}

export const setSelecting = (selecting: boolean) => set({ selecting });
export const setSelection = (selection: RangeSelection | null) => set({ selection, selecting: false });
export const requestPrompt = (prompt: string) => set({ request: { id: nextRequest++, prompt } });
export const clearRequest = (id: number) => {
  if (state.request?.id === id) set({ request: null });
};

/** Summarizes bars i0..i1 (inclusive, clamped, at most MAX_RANGE_BARS ending at i1). */
export function selectRange(candles: readonly Candle[], i0: number, i1: number, symbol: string, interval: Interval): RangeSelection | null {
  if (candles.length === 0) return null;
  const last = candles.length - 1;
  const end = Math.min(Math.max(Math.round(Math.max(i0, i1)), 0), last);
  const start = Math.max(Math.min(Math.max(Math.round(Math.min(i0, i1)), 0), last), end - MAX_RANGE_BARS + 1);
  if (end - start < 1) return null;
  const bars = candles.slice(start, end + 1);
  const first = bars[0];
  const final = bars[bars.length - 1];
  return {
    symbol,
    interval,
    from: first.time,
    to: final.time,
    bars: bars.length,
    changePct: first.open ? ((final.close - first.open) / first.open) * 100 : 0,
    high: Math.max(...bars.map((c) => c.high)),
    low: Math.min(...bars.map((c) => c.low)),
  };
}

/** Quick-pick sizes offered next to the drag gesture (keyboard and single-pointer path). */
export const QUICK_RANGE_BARS = [20, 50, 100] as const;

/** The last `n` bars (clamped to what is loaded), or null when fewer than two bars exist. */
export function selectLastBars(candles: readonly Candle[], n: number, symbol: string, interval: Interval): RangeSelection | null {
  return selectRange(candles, candles.length - n, candles.length - 1, symbol, interval);
}
