import { isArray, isObject, loadJson, saveJson } from "@/lib/storage";
import { AI_STRATEGIES_KEY } from "@/lib/storageKeys";
import type { StrategySpec } from "./spec";

/** Pure: keeps the entries of a stored list that look like a saved strategy (an object with a string name). */
export function parseSavedStrategies(raw: unknown): StrategySpec[] {
  if (!isArray(raw)) return [];
  return raw.filter((s): s is StrategySpec => isObject(s) && typeof s.name === "string");
}

export const readSavedStrategies = (): StrategySpec[] => parseSavedStrategies(loadJson<unknown>(AI_STRATEGIES_KEY, []));

/** Saves a strategy from the copilot (replacing one with the same name). Returns false when storage refused it. */
export function saveStrategy(spec: StrategySpec): boolean {
  const saved = readSavedStrategies().filter((s) => s.name !== spec.name);
  return saveJson(AI_STRATEGIES_KEY, [...saved, spec]);
}
