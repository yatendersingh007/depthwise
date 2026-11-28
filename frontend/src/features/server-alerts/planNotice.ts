import type { ServerAlert } from "./types";

/** What GET /api/alerts reports after a plan downgrade paused alerts: the plan's active limit and how many are still paused for it. */
export interface PlanPaused {
  limit: number;
  paused: number;
}

/** The one notice the owner sees; N is the plan's active limit, M the alerts paused for it. */
export const planPausedNotice = ({ limit, paused }: PlanPaused) =>
  `Your plan allows ${limit} active alerts. We paused the newest ${paused}; resume any after upgrading or after pausing others.`;

/** Alerts that were paused because of the plan limit and are still off. */
export const countPlanPaused = (alerts: Pick<ServerAlert, "active" | "pausedReason">[]) => alerts.filter((a) => !a.active && a.pausedReason === "plan_limit").length;

/**
 * The notice data after the cached alerts changed (a resume, an edit, a delete): the same limit with
 * the count recomputed, and null once none remain so the notice goes away.
 */
export const refreshPlanPaused = (prev: PlanPaused | null | undefined, alerts: Pick<ServerAlert, "active" | "pausedReason">[]): PlanPaused | null => {
  if (!prev) return null;
  const paused = countPlanPaused(alerts);
  return paused > 0 ? { limit: prev.limit, paused } : null;
};
