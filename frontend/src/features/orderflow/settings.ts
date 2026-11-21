import { useSyncExternalStore } from "react";
import { STATE_SYNC_EVENT, type StateSyncDetail } from "@/lib/cloudSync";
import { loadJson, saveJson } from "@/lib/storage";

export type FootprintMode = "off" | "auto" | "on";

export interface OrderflowSettings {
  heatmap: boolean;
  /** Heatmap color gain, 0.25–4. */
  intensity: number;
  /** "auto": footprint cells once bars are wide enough; "on": footprint chart mode. */
  footprint: FootprintMode;
  cvd: boolean;
  bubbles: boolean;
}

export const SETTINGS_KEY = "tradeview:orderflow";

export const DEFAULT_SETTINGS: OrderflowSettings = { heatmap: false, intensity: 1, footprint: "off", cvd: false, bubbles: false };

const clamp = (v: unknown, min: number, max: number, def: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : def;

function sanitize(raw: unknown): OrderflowSettings {
  const r = (typeof raw === "object" && raw ? raw : {}) as Partial<Record<keyof OrderflowSettings, unknown>>;
  return {
    heatmap: r.heatmap === true,
    intensity: clamp(r.intensity, 0.25, 4, DEFAULT_SETTINGS.intensity),
    footprint: r.footprint === "auto" || r.footprint === "on" ? r.footprint : "off",
    cvd: r.cvd === true,
    bubbles: r.bubbles === true,
  };
}

let current: OrderflowSettings | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());

export function getSettings(): OrderflowSettings {
  if (current) return current;
  if (typeof window === "undefined") return DEFAULT_SETTINGS;
  current = sanitize(loadJson(SETTINGS_KEY, DEFAULT_SETTINGS));
  // Pick up settings changed on another device (cloud sync).
  window.addEventListener(STATE_SYNC_EVENT, (e) => {
    const keys = (e as CustomEvent<StateSyncDetail>).detail?.keys;
    if (!keys?.includes(SETTINGS_KEY)) return;
    current = sanitize(loadJson(SETTINGS_KEY, DEFAULT_SETTINGS));
    emit();
  });
  return current;
}

export function updateSettings(patch: Partial<OrderflowSettings>) {
  current = sanitize({ ...getSettings(), ...patch });
  saveJson(SETTINGS_KEY, current);
  emit();
}

export function subscribeSettings(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function useOrderflowSettings(): OrderflowSettings {
  return useSyncExternalStore(subscribeSettings, getSettings, () => DEFAULT_SETTINGS);
}
