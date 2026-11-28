import { describe, expect, it } from "vitest";
import { countPlanPaused, planPausedNotice, refreshPlanPaused } from "./planNotice";

describe("plan downgrade notice", () => {
  it("says the limit and how many were paused, in plain words", () => {
    expect(planPausedNotice({ limit: 20, paused: 5 })).toBe(
      "Your plan allows 20 active alerts. We paused the newest 5; resume any after upgrading or after pausing others.",
    );
    expect(planPausedNotice({ limit: 3, paused: 1 })).toMatch(/^Your plan allows 3 active alerts\. We paused the newest 1;/);
    expect(planPausedNotice({ limit: 20, paused: 5 })).not.toMatch(/[–—]/);
  });

  it("counts only alerts paused by the plan that are still off", () => {
    const alerts = [
      { active: false, pausedReason: "plan_limit" as const },
      { active: false, pausedReason: "plan_limit" as const },
      { active: true, pausedReason: null },
      { active: false, pausedReason: null },
    ];
    expect(countPlanPaused(alerts)).toBe(2);
  });

  it("recomputes the count after a change and clears when none remain", () => {
    const prev = { limit: 20, paused: 3 };
    const off = { active: false, pausedReason: "plan_limit" as const };
    expect(refreshPlanPaused(prev, [off, off, { active: true, pausedReason: null }])).toEqual({ limit: 20, paused: 2 });
    expect(refreshPlanPaused(prev, [{ active: true, pausedReason: null }])).toBeNull();
    expect(refreshPlanPaused(null, [off])).toBeNull();
    expect(refreshPlanPaused(undefined, [off])).toBeNull();
  });
});
