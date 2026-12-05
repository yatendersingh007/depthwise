import { describe, expect, it } from "vitest";
import { createTracker, type TrackName, type TrackProps } from "./track";

const make = () => {
  const out: [TrackName, TrackProps | undefined][] = [];
  return { out, t: createTracker((n, p) => out.push([n, p])) };
};

describe("tracker", () => {
  it("holds steps until the signed-in account is known, then sends each once", () => {
    const { out, t } = make();
    t.track("first_chart_loaded");
    t.track("first_chart_loaded");
    expect(out).toEqual([]);
    t.setUser("u1");
    expect(out).toEqual([["first_chart_loaded", undefined]]);
    t.track("first_chart_loaded");
    t.track("plans_viewed", { source: "toolbar" });
    t.track("plans_viewed", { source: "toolbar" });
    expect(out.map(([n]) => n)).toEqual(["first_chart_loaded", "plans_viewed"]);
  });

  it("sends nothing for a signed-out visitor, and drops what was waiting", () => {
    const { out, t } = make();
    t.track("app_open");
    t.setUser(null);
    t.track("layout_saved");
    expect(out).toEqual([]);
    t.setUser("u2");
    expect(out).toEqual([]);
  });

  it("treats a different account as new", () => {
    const { out, t } = make();
    t.setUser("a");
    t.track("app_open");
    t.setUser("b");
    t.track("app_open");
    expect(out).toHaveLength(2);
  });

  it("keeps steps with different properties apart", () => {
    const { out, t } = make();
    t.setUser("a");
    t.track("upgrade_clicked", { plan: "pro" });
    t.track("upgrade_clicked", { plan: "plus" });
    expect(out).toHaveLength(2);
  });
});
