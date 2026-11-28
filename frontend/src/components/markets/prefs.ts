import { isCategoryId, type CategoryId, type Chip, type Sort } from "@/lib/marketLists";
import { isObject, loadJson, saveJson } from "@/lib/storage";
import { MARKETS_LIST_KEY, MARKETS_SETTINGS_KEY } from "@/lib/storageKeys";

/** The Markets list's saved choices (category, per-category variant, sort, chip). Kept per browser, synced like every tradeview:* key. */
export interface Prefs {
  cat: CategoryId;
  variants: Partial<Record<CategoryId, string>>;
  sort: Sort | null;
  chip: Chip;
}
export const DEFAULT_PREFS: Prefs = { cat: "watchlist", variants: {}, sort: null, chip: "all" };

/** Pure: turns any stored value into valid prefs (anything unusable falls back to the defaults). */
export function parseMarketsListPrefs(raw: unknown): Prefs {
  const p = isObject(raw) ? raw : {};
  const s = isObject(p.sort) ? p.sort : null;
  const sortOk = s !== null && (s.key === "name" || s.key === "price" || s.key === "change") && (s.dir === "asc" || s.dir === "desc");
  const variants: Partial<Record<CategoryId, string>> = {};
  if (isObject(p.variants)) {
    for (const [k, v] of Object.entries(p.variants)) if (isCategoryId(k) && typeof v === "string") variants[k] = v;
  }
  return {
    cat: isCategoryId(p.cat) ? p.cat : DEFAULT_PREFS.cat,
    variants,
    sort: sortOk ? ({ key: s.key, dir: s.dir } as Sort) : null,
    chip: p.chip === "gainers" || p.chip === "losers" ? p.chip : DEFAULT_PREFS.chip,
  };
}

/**
 * Reads the list prefs from their own key. Before that key exists, the old shared key (which the
 * Markets settings module also writes) is read once and its four list fields are copied across.
 * This module never writes or deletes the old key: settings.ts owns it.
 */
export function readMarketsListPrefs(): Prefs {
  const own = loadJson<unknown>(MARKETS_LIST_KEY, null);
  if (isObject(own)) return parseMarketsListPrefs(own);
  const legacy = loadJson<unknown>(MARKETS_SETTINGS_KEY, null);
  if (!isObject(legacy)) return DEFAULT_PREFS;
  const migrated = parseMarketsListPrefs(legacy);
  saveJson(MARKETS_LIST_KEY, migrated);
  return migrated;
}

export function writeMarketsListPrefs(p: Prefs): void {
  saveJson(MARKETS_LIST_KEY, p);
}
