import { CATEGORIES, matchIndicators, type Category, type IndicatorDef, type IndicatorMatch } from "@/lib/indicatorCatalog";
import { cloneInstances, createInstance, crossesSoftLimit, type IndicatorInstance } from "@/lib/indicatorModel";

/**
 * Pure picker logic (kept out of the components so it can be unit tested): adding never
 * blocks, and reaching the soft limit asks for a non-blocking performance note.
 */

export interface AddResult {
  list: IndicatorInstance[];
  added: IndicatorInstance[];
  /** This add reached the soft limit: show the "Hide some / Dismiss" note. */
  softLimit: boolean;
}

/** Adds one instance of `type` (always; there is no hard cap), colored apart from its siblings. */
export function addIndicator(list: readonly IndicatorInstance[], type: string): AddResult {
  const inst = createInstance(type, {}, list);
  const next = [...list, inst];
  return { list: next, added: [inst], softLimit: crossesSoftLimit(list.length, next.length) };
}

/** Applies a template's instances (fresh ids), replacing the chart's set or adding to it; nothing is skipped. */
export function applyTemplate(list: readonly IndicatorInstance[], template: readonly IndicatorInstance[], mode: "replace" | "add"): AddResult {
  const base = mode === "replace" ? [] : [...list];
  const added = cloneInstances(template);
  const next = [...base, ...added];
  return { list: next, added, softLimit: crossesSoftLimit(mode === "replace" ? 0 : list.length, next.length) };
}

export type Filter = "all" | "favorites" | Category;

export interface LibrarySection {
  id: string;
  label: string;
  items: IndicatorMatch[];
}

/**
 * The library list: a ranked flat list while searching or filtering; otherwise a Favorites
 * section pinned on top (when there are any) followed by every category.
 */
export function librarySections(query: string, filter: Filter, favorites: readonly string[], defs?: readonly IndicatorDef[]): LibrarySection[] {
  const matches = matchIndicators(query, defs).filter(({ def }) => {
    if (filter === "favorites") return favorites.includes(def.type);
    return filter === "all" || def.category === filter;
  });
  if (query.trim() || filter !== "all") return [{ id: "results", label: "", items: matches }];
  const pinned = favorites.length ? [{ id: "favorites", label: "Favorites", items: matches.filter(({ def }) => favorites.includes(def.type)) }] : [];
  return [...pinned, ...CATEGORIES.map((c) => ({ id: c.id, label: c.label, items: matches.filter(({ def }) => def.category === c.id) }))].filter(
    (s) => s.items.length > 0,
  );
}
