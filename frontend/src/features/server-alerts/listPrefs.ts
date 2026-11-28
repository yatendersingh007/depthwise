import { isObject, loadJson } from "@/lib/storage";
import { SORTS, type AlertSort } from "./describe";

/** Sort order and the current-symbol filter of the alerts list, remembered in this browser. */
export const LIST_PREFS_KEY = "tradeview:alerts.list-prefs";

export interface ListPrefs {
  sort: AlertSort;
  thisSymbol: boolean;
}

export const DEFAULT_LIST_PREFS: ListPrefs = { sort: "newest", thisSymbol: false };

/** Pure: turns any stored value into valid list prefs (anything unusable falls back to the defaults). */
export function parseListPrefs(raw: unknown): ListPrefs {
  const p = isObject(raw) ? raw : {};
  return {
    sort: SORTS.includes(p.sort as AlertSort) ? (p.sort as AlertSort) : DEFAULT_LIST_PREFS.sort,
    thisSymbol: p.thisSymbol === true,
  };
}

export const readListPrefs = (): ListPrefs => parseListPrefs(loadJson<unknown>(LIST_PREFS_KEY, null));
