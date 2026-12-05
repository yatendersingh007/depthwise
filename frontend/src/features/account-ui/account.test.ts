import { describe, expect, it } from "vitest";
import { grants, inQuietHours, type NotificationPrefs } from "../../lib/account";
import { googleSignInUrl, type PlanLimits } from "../../lib/auth";
import { checkCredentials, initials, mayFocusEmail, passwordScore, syncLabel, timeAgo } from "./format";
import { planRows } from "./planCopy";

const prefs = (enabled: boolean, start: string, end: string): NotificationPrefs => ({ sound: true, quietHours: { enabled, start, end } });
const at = (h: number, m = 0) => new Date(2026, 0, 1, h, m);

describe("entitlements", () => {
  it("treats null as unlimited, booleans as switches and numbers as capacity", () => {
    expect(grants(null, 999)).toBe(true);
    expect(grants(true)).toBe(true);
    expect(grants(false)).toBe(false);
    expect(grants(4, 4)).toBe(true);
    expect(grants(4, 5)).toBe(false);
    expect(grants(0)).toBe(false);
  });
});

describe("quiet hours", () => {
  it("is off when disabled or empty", () => {
    expect(inQuietHours(prefs(false, "22:00", "07:00"), at(23))).toBe(false);
    expect(inQuietHours(prefs(true, "09:00", "09:00"), at(9))).toBe(false);
  });
  it("handles same-day and overnight windows", () => {
    expect(inQuietHours(prefs(true, "12:00", "14:00"), at(13))).toBe(true);
    expect(inQuietHours(prefs(true, "12:00", "14:00"), at(14))).toBe(false);
    expect(inQuietHours(prefs(true, "22:00", "07:00"), at(23, 30))).toBe(true);
    expect(inQuietHours(prefs(true, "22:00", "07:00"), at(6, 59))).toBe(true);
    expect(inQuietHours(prefs(true, "22:00", "07:00"), at(7))).toBe(false);
  });
});

describe("format", () => {
  it("builds initials", () => {
    expect(initials("Night Owl")).toBe("NO");
    expect(initials("  trader ")).toBe("TR");
    expect(initials("Ana Maria Lopez")).toBe("AL");
    expect(initials("")).toBe("?");
  });

  it("scores passwords by length, then variety", () => {
    expect(passwordScore("")).toBe(0);
    expect(passwordScore("short")).toBe(1);
    expect(passwordScore("longenough")).toBe(2);
    expect(passwordScore("longenoughpass")).toBe(3);
    expect(passwordScore("Longenough-pass1")).toBe(4);
  });

  it("describes sync state", () => {
    const now = 1_000_000_000;
    expect(timeAgo(now - 10_000, now)).toBe("just now");
    expect(timeAgo(now - 5 * 60_000, now)).toBe("5 min ago");
    expect(syncLabel({ status: "synced", lastSyncedAt: now - 2 * 3600_000, error: null }, now)).toBe("Synced 2 h ago");
    expect(syncLabel({ status: "error", lastSyncedAt: null, error: "Synced storage quota exceeded" }, now)).toMatch(/quota/);
    expect(syncLabel({ status: "offline", lastSyncedAt: null, error: null }, now)).toMatch(/Offline/);
  });
});

describe("plan copy", () => {
  const limits: PlanLimits = {
    charts: 4,
    indicatorsPerChart: null,
    serverAlerts: 20,
    webhooks: false,
    orderFlowHistoryDays: 1,
    portfolioBacktests: false,
    stateKeys: 100,
    stateBytes: 4 * 1024 * 1024,
  };
  it("renders every limit in plain words and marks missing features", () => {
    const rows = planRows(limits);
    expect(rows.map((r) => r.text)).toEqual([
      "4 charts per layout",
      "Unlimited indicators",
      "20 server alerts that fire while you're away",
      "Webhook alerts",
      "1 day of order-flow history",
      "Portfolio backtests",
      "Cloud sync: 100 items, 4 MB",
    ]);
    expect(rows.filter((r) => !r.included).map((r) => r.feature)).toEqual(["webhooks", "portfolioBacktests"]);
  });
});

describe("checkCredentials (noValidate sign-in and register)", () => {
  it("lets a filled form through", () => {
    expect(checkCredentials("signin", "a@b.co", "x")).toBeNull();
    expect(checkCredentials("register", " a@b.co ", "longenough")).toBeNull();
    expect(checkCredentials("forgot", "a@b.co", "")).toBeNull();
  });

  it("reports empty fields inline instead of the browser's bubble", () => {
    const both = checkCredentials("signin", "", "");
    expect(both?.fields).toEqual({ email: "Enter your email address", password: "Enter your password" });
    expect(both?.message).toBe("Fill in your email and password to continue.");
    expect(checkCredentials("signin", "a@b.co", "")).toEqual({ message: "Enter your password.", fields: { password: "Enter your password" } });
    expect(checkCredentials("register", "a@b.co", "")?.fields.password).toBe("Choose a password");
    expect(checkCredentials("forgot", "  ", "")).toEqual({ message: "Enter your email address.", fields: { email: "Enter your email address" } });
  });

  it("checks the address shape and the register length", () => {
    expect(checkCredentials("signin", "not-an-email", "x")?.fields.email).toBe("Enter a valid email address");
    expect(checkCredentials("register", "a@b.co", "short")).toEqual({
      message: "Use at least 8 characters for your password.",
      fields: { password: "At least 8 characters" },
    });
    expect(checkCredentials("signin", "a@b.co", "short")).toBeNull(); // sign-in has no length rule
  });
});

describe("sign-in errors", () => {
  it("a rate-limited attempt (429) says to wait a few minutes, matching the server's 15 minute window", async () => {
    const { ApiError } = await import("@/lib/api");
    const { toFormError } = await import("./api");
    const out = toFormError(new ApiError(429, "Too many attempts. Try again later."));
    expect(out.message).toBe("Too many attempts. Wait a few minutes and try again.");
    expect(out.message).not.toMatch(/a minute/);
  });
});

describe("recent sign-in required (reauth_required)", () => {
  it("tells a Google-only user to sign in with Google again, in plain words and flags the code", async () => {
    const { ApiError } = await import("@/lib/api");
    const { toFormError } = await import("./api");
    const out = toFormError(new ApiError(403, "server wording", { error: "server wording", code: "reauth_required" }));
    expect(out.code).toBe("reauth_required");
    expect(out.message).toBe("For your safety, sign in again with Google, then try this again.");
    expect(out.message).not.toMatch(/[\u2013\u2014]/);
    expect(toFormError(new ApiError(403, "Nope")).code).toBeUndefined();
  });
});

describe("mayFocusEmail (the sign-in animation must not steal focus from a field being typed in)", () => {
  it("allows it from a button, the page or nothing, never from a text field", () => {
    expect(mayFocusEmail(null)).toBe(true);
    expect(mayFocusEmail(undefined)).toBe(true);
    expect(mayFocusEmail({ tagName: "BUTTON" })).toBe(true);
    expect(mayFocusEmail({ tagName: "BODY" })).toBe(true);
    expect(mayFocusEmail({ tagName: "INPUT" })).toBe(false);
    expect(mayFocusEmail({ tagName: "input" })).toBe(false);
    expect(mayFocusEmail({ tagName: "TEXTAREA" })).toBe(false);
  });
});

describe("googleSignInUrl", () => {
  it("tells the server the Terms box was ticked only when it was", () => {
    expect(googleSignInUrl()).toMatch(/\/api\/auth\/google$/);
    expect(googleSignInUrl(false)).toMatch(/\/api\/auth\/google$/);
    expect(googleSignInUrl(true)).toMatch(/\/api\/auth\/google\?accepted_terms=1$/);
  });
});
