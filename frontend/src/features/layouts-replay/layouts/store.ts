import { useSyncExternalStore } from "react";
import { STATE_SYNC_EVENT, type StateSyncDetail } from "@/lib/cloudSync";
import { loadJson, saveJson } from "@/lib/storage";
import type { ChartConfig, Layout } from "@/lib/types";
import { activeLayout, makeLayout, restoreLayouts, type LayoutsState, type SavedLayout } from "./model";

/** Saved under a `tradeview:` key, so cloud sync carries layouts between devices. */
export const LAYOUTS_KEY = "tradeview:layouts";

let state: LayoutsState | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

export function subscribeLayouts(fn: () => void) {
  listeners.add(fn);
  if (listeners.size === 1 && typeof window !== "undefined") window.addEventListener(STATE_SYNC_EVENT, onRemote);
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener(STATE_SYNC_EVENT, onRemote);
  };
}

function onRemote(e: Event) {
  const keys = (e as CustomEvent<StateSyncDetail>).detail?.keys ?? [];
  if (!keys.includes(LAYOUTS_KEY)) return;
  const remote = restoreLayouts(loadJson<unknown>(LAYOUTS_KEY, null));
  if (remote) {
    state = remote;
    emit();
  }
}

export const getLayouts = () => state;

/** Null until `initLayouts` ran (after the page restored its grid). */
export const useLayouts = () => useSyncExternalStore(subscribeLayouts, getLayouts, () => null);

/** Loads saved layouts, or starts with one named "Default" holding the current grid. */
export function initLayouts(grid: Layout, charts: readonly ChartConfig[]): LayoutsState {
  if (state) return state;
  state = restoreLayouts(loadJson<unknown>(LAYOUTS_KEY, null)) ?? {
    activeId: "",
    items: [],
    countdown: true,
    autosave: true,
    sort: "recent",
  };
  if (state.items.length === 0) {
    const first = makeLayout("Default", grid, charts, Date.now());
    state = { ...state, activeId: first.id, items: [first] };
    saveJson(LAYOUTS_KEY, state);
  }
  emit();
  return state;
}

export function setLayouts(fn: (s: LayoutsState) => LayoutsState) {
  if (!state) return;
  const next = fn(state);
  if (next === state) return;
  state = next;
  saveJson(LAYOUTS_KEY, state);
  emit();
}

export const currentLayout = (): SavedLayout | null => (state ? activeLayout(state) : null);
