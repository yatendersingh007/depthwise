import { LAYOUTS, type Layout } from "@/lib/types";

/** The saved workspace as a plain object: a stored `null`, string, number or array is treated as nothing saved. */
export function storedObject<T extends object>(raw: unknown): Partial<T> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Partial<T>) : {};
}

/** A chart-cell index that always exists: an integer in [0, count - 1], 0 for anything else. */
export function clampFocus(active: unknown, count: number): number {
  if (typeof active !== "number" || !Number.isInteger(active)) return 0;
  return Math.max(0, Math.min(active, count - 1));
}

/** The saved layout (default "1") and the focused cell it can hold. */
export function restoreLayoutFocus(s: { layout?: unknown; active?: unknown }): { layout: Layout; count: number; active: number } {
  const found = LAYOUTS.find((l) => l.value === s.layout) ?? LAYOUTS.find((l) => l.value === "1")!;
  return { layout: found.value, count: found.count, active: clampFocus(s.active, found.count) };
}
