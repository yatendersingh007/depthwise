import { useSyncExternalStore } from "react";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { loadJson, saveJson } from "@/lib/storage";

/** Markets feature preferences (synced to the account like every tradeview:* key). */
export interface MarketsSettings {
  /** Funding-rate pane under each chart. */
  fundingPane: boolean;
  /** Open-interest pane under each chart. */
  oiPane: boolean;
  /** Liquidation feed: the focused pair or the whole market. */
  liqScope: "pair" | "all";
  /** Hide liquidations smaller than this (quote asset). */
  liqMin: number;
}

const KEY = "tradeview:markets";
const DEFAULTS: MarketsSettings = { fundingPane: false, oiPane: false, liqScope: "all", liqMin: 0 };

let state: MarketsSettings | null = null;
const listeners = new Set<() => void>();

function read(): MarketsSettings {
  const raw = loadJson<Partial<MarketsSettings>>(KEY, {});
  return {
    fundingPane: typeof raw.fundingPane === "boolean" ? raw.fundingPane : DEFAULTS.fundingPane,
    oiPane: typeof raw.oiPane === "boolean" ? raw.oiPane : DEFAULTS.oiPane,
    liqScope: raw.liqScope === "pair" ? "pair" : "all",
    liqMin: typeof raw.liqMin === "number" && raw.liqMin >= 0 ? raw.liqMin : DEFAULTS.liqMin,
  };
}

export function getMarketsSettings(): MarketsSettings {
  return (state ??= typeof window === "undefined" ? DEFAULTS : read());
}

export function setMarketsSettings(patch: Partial<MarketsSettings>) {
  state = { ...getMarketsSettings(), ...patch };
  saveJson(KEY, state);
  listeners.forEach((fn) => fn());
}

let remoteOff: (() => void) | null = null;

export function subscribeMarketsSettings(fn: () => void): () => void {
  listeners.add(fn);
  // Pick up changes made on another device once cloud sync applies them.
  remoteOff ??= onRemoteStateApplied((keys) => {
    if (!keys.includes(KEY)) return;
    state = read();
    listeners.forEach((l) => l());
  });
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && remoteOff) {
      remoteOff();
      remoteOff = null;
    }
  };
}

export function useMarketsSettings(): MarketsSettings {
  return useSyncExternalStore(subscribeMarketsSettings, getMarketsSettings, () => DEFAULTS);
}
