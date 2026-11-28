import { parseIstLocal } from "./time.js";

const DAY_MS = 86_400_000;
/** The notice and the warning start this many days before the Data API plan ends (mirrored in frontend/src/lib/indianData.ts). */
export const PLAN_SOON_DAYS = 7;

export interface PlanState {
  state: "ok" | "soon" | "ended" | "unknown";
  /** Whole days left, rounded up; 0 when ended or unknown. */
  days: number;
}

/** Where a Dhan Data API plan stands, from the profile's `dataValidity` (IST wall-clock time). */
export function planState(dataValidity: string | null | undefined, now: number): PlanState {
  const end = parseIstLocal(dataValidity);
  if (Number.isNaN(end)) return { state: "unknown", days: 0 };
  if (now >= end) return { state: "ended", days: 0 };
  const days = Math.ceil((end - now) / DAY_MS);
  return { state: days <= PLAN_SOON_DAYS ? "soon" : "ok", days };
}
