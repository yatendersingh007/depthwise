import { useSyncExternalStore } from "react";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { indicatorDef } from "@/lib/indicatorCatalog";
import { defaultsOf, sanitizeDefaults, sanitizeInstances, type IndicatorInstance, type InstanceDefaults } from "@/lib/indicatorModel";
import { loadJson, saveJson } from "@/lib/storage";

/** Favorites and saved indicator templates, shared by every chart (cloud-synced key). */
export const PREFS_KEY = "tradeview:indicators";
export const MAX_TEMPLATES = 50;
export const TEMPLATE_NAME_MAX = 40;

export interface IndicatorTemplate {
  id: string;
  name: string;
  createdAt: number;
  indicators: IndicatorInstance[];
}

export interface IndicatorPrefs {
  favorites: readonly string[];
  templates: readonly IndicatorTemplate[];
  /** Types added most recently, newest first (the picker's Recent group). */
  recent?: readonly string[];
  /** "Save as my default": the starting point for new instances of a type. */
  defaults?: Readonly<Record<string, InstanceDefaults>>;
}

/** How many recently added types the picker remembers. */
export const MAX_RECENT = 6;

const EMPTY: IndicatorPrefs = { favorites: [], templates: [] };

function sanitize(raw: unknown): IndicatorPrefs {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const known = (t: unknown): t is string => typeof t === "string" && !!indicatorDef(t);
  const favorites = Array.isArray(r.favorites) ? r.favorites.filter(known) : [];
  const templates = (Array.isArray(r.templates) ? r.templates : []).flatMap((t): IndicatorTemplate[] => {
    if (!t || typeof t !== "object") return [];
    const { id, name, createdAt, indicators } = t as Record<string, unknown>;
    if (typeof id !== "string" || typeof name !== "string" || !name.trim()) return [];
    return [{ id, name: name.slice(0, TEMPLATE_NAME_MAX), createdAt: Number(createdAt) || 0, indicators: sanitizeInstances(indicators) }];
  });
  const recent = [...new Set(Array.isArray(r.recent) ? r.recent.filter(known) : [])].slice(0, MAX_RECENT);
  const defaults: Record<string, InstanceDefaults> = {};
  if (r.defaults && typeof r.defaults === "object" && !Array.isArray(r.defaults)) {
    for (const [type, value] of Object.entries(r.defaults as Record<string, unknown>)) {
      const d = known(type) ? sanitizeDefaults(type, value) : undefined;
      if (d) defaults[type] = d;
    }
  }
  return {
    favorites: [...new Set(favorites)],
    templates: templates.slice(0, MAX_TEMPLATES),
    ...(recent.length ? { recent } : {}),
    ...(Object.keys(defaults).length ? { defaults } : {}),
  };
}

let prefs: IndicatorPrefs | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
let watching = false;

/**
 * Drops the cache when cloud sync brings a newer copy from another device. Installed once for
 * the module's lifetime: the picker may be closed then, and a stale cache saved later would be
 * pushed over the synced data.
 */
function watchRemote() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  onRemoteStateApplied((keys) => {
    if (!keys.includes(PREFS_KEY)) return;
    prefs = null;
    emit();
  });
}

const get = () => {
  watchRemote();
  return (prefs ??= sanitize(loadJson<unknown>(PREFS_KEY, EMPTY)));
};

function subscribe(fn: () => void) {
  watchRemote();
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** Saves a change; empty optional fields are left out so the stored value stays small. */
function set(patch: Partial<IndicatorPrefs>) {
  const merged = { ...get(), ...patch };
  const next: IndicatorPrefs = { favorites: merged.favorites, templates: merged.templates };
  if (merged.recent?.length) next.recent = merged.recent;
  if (merged.defaults && Object.keys(merged.defaults).length) next.defaults = merged.defaults;
  prefs = next;
  saveJson(PREFS_KEY, next);
  emit();
}

export const useIndicatorPrefs = () => useSyncExternalStore(subscribe, get, () => EMPTY);

/** The current prefs outside React (e.g. the user's defaults when an indicator is added). */
export const getIndicatorPrefs = get;

export function toggleFavorite(type: string) {
  const { favorites } = get();
  set({ favorites: favorites.includes(type) ? favorites.filter((t) => t !== type) : [...favorites, type] });
}

/** Records that these types were just added (newest first, de-duplicated, capped). */
export function noteRecent(types: readonly string[]) {
  const fresh = [...new Set([...types].reverse())].filter((t) => indicatorDef(t));
  if (fresh.length === 0) return;
  const recent = [...fresh, ...(get().recent ?? []).filter((t) => !fresh.includes(t))].slice(0, MAX_RECENT);
  set({ recent });
}

/** Keeps an instance's look and parameters as the starting point for new instances of its type. */
export function saveMyDefault(inst: IndicatorInstance) {
  set({ defaults: { ...(get().defaults ?? {}), [inst.type]: defaultsOf(inst) } });
}

/** Forgets the user's default for a type (new instances use the built-in defaults again). */
export function clearMyDefault(type: string) {
  const defaults = { ...(get().defaults ?? {}) };
  delete defaults[type];
  set({ defaults });
}

/** Saves a template; an existing one with the same name (case-insensitive) is replaced. */
export function saveTemplate(name: string, indicators: readonly IndicatorInstance[]): IndicatorTemplate {
  const clean = name.trim().slice(0, TEMPLATE_NAME_MAX);
  const { favorites, templates } = get();
  const template: IndicatorTemplate = {
    id: `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: clean,
    createdAt: Date.now(),
    indicators: indicators.map((i) => ({ ...i, params: { ...i.params } })),
  };
  const rest = templates.filter((t) => t.name.toLowerCase() !== clean.toLowerCase());
  set({ favorites, templates: [template, ...rest].slice(0, MAX_TEMPLATES) });
  return template;
}

export type RenameResult = { ok: true } | { ok: false; error: string };

/** Renames a template in place; refuses an empty name or one another template already uses. */
export function renameTemplate(id: string, name: string): RenameResult {
  const clean = name.trim().slice(0, TEMPLATE_NAME_MAX);
  const { favorites, templates } = get();
  if (!clean) return { ok: false, error: "Enter a name." };
  if (!templates.some((t) => t.id === id)) return { ok: false, error: "That set no longer exists." };
  if (templates.some((t) => t.id !== id && t.name.toLowerCase() === clean.toLowerCase())) return { ok: false, error: `Another set is already called “${clean}”.` };
  set({ favorites, templates: templates.map((t) => (t.id === id ? { ...t, name: clean } : t)) });
  return { ok: true };
}

export function deleteTemplate(id: string) {
  const { favorites, templates } = get();
  set({ favorites, templates: templates.filter((t) => t.id !== id) });
}

// --- Anchored VWAP: which instance is waiting for a click on the focused chart ---
let anchoring: string | null = null;
const anchorListeners = new Set<() => void>();

export function requestAnchor(instanceId: string | null) {
  anchoring = instanceId;
  anchorListeners.forEach((fn) => fn());
}

export const useAnchorRequest = () =>
  useSyncExternalStore(
    (fn) => {
      anchorListeners.add(fn);
      return () => {
        anchorListeners.delete(fn);
      };
    },
    () => anchoring,
    () => null,
  );
