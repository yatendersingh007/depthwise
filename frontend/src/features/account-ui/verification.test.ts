import { describe, expect, it } from "vitest";
import type { User } from "@/lib/auth";
import { ApiError } from "@/lib/api";
import { errorCode } from "./api";
import {
  announceAccountChange,
  attemptsLeftFrom,
  CHOICE_NOT_MINE_LABEL,
  CHOICE_PASSWORD_LABEL,
  confirmedBody,
  canResetByEmail,
  isUnverified,
  linkProblem,
  onAccountChange,
  planConfirm,
  readLinkToken,
  readSignInIntent,
  RESET_MAIL_DELAY_NOTE,
  resendWait,
  signInHref,
  stripLinkToken,
  wrongPasswordMessage,
} from "./verification";

const user = (extra: object = {}) => ({ id: "u", email: "a@example.com", displayName: "A", plan: "free", createdAt: 0, ...extra }) as User;
const TOKEN = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd";

describe("verification helpers", () => {
  it("only flags accounts the server says are unconfirmed", () => {
    expect(isUnverified(user({ emailVerified: false }))).toBe(true);
    expect(isUnverified(user({ emailVerified: true }))).toBe(false);
    expect(isUnverified(user())).toBe(false);
    expect(isUnverified(null)).toBe(false);
  });

  it("assumes reset by email works unless the server says otherwise", () => {
    expect(canResetByEmail({ password: true, google: false })).toBe(true);
    expect(canResetByEmail({ password: true, google: false, passwordReset: false } as never)).toBe(false);
    expect(canResetByEmail(null)).toBe(true);
  });

  it("reads the link code from the fragment or the query", () => {
    expect(readLinkToken(`#token=${TOKEN}`)).toBe(TOKEN);
    expect(readLinkToken("", `?token=${TOKEN}`)).toBe(TOKEN);
    expect(readLinkToken(`#token=${encodeURIComponent(TOKEN)}&x=1`)).toBe(TOKEN);
    expect(readLinkToken("#token=short")).toBe("");
    expect(readLinkToken("#token=<script>alert(1)</script>xxxxxxxxxxxx")).toBe("");
    expect(readLinkToken("")).toBe("");
  });

  it("removes the code from the address bar but keeps the rest", () => {
    expect(stripLinkToken(`https://app.example.com/reset-password#token=${TOKEN}`)).toBe("/reset-password");
    expect(stripLinkToken(`https://app.example.com/verify-email?a=1&token=${TOKEN}#token=${TOKEN}&b=2`)).toBe("/verify-email?a=1#b=2");
  });

  it("counts down the resend pause", () => {
    expect(resendWait(null, 1000)).toBe(0);
    expect(resendWait(0, 1, 60_000)).toBe(60);
    expect(resendWait(0, 59_001, 60_000)).toBe(1);
    expect(resendWait(0, 60_000, 60_000)).toBe(0);
  });

  it("explains each link problem in our own words", () => {
    expect(linkProblem("reset", "expired").body).toMatch(/30 minutes/);
    expect(linkProblem("verify", "expired").body).toMatch(/24 hours/);
    expect(linkProblem("reset", "used").title).toMatch(/already used/);
    expect(linkProblem("verify", "missing").title).toMatch(/needs the link/);
    expect(linkProblem("reset", "invalid").title).toBe(linkProblem("reset", "unknown").title);
  });

  it("tells the user who said they did not create the account what was removed and what to do, without dashes", () => {
    expect(confirmedBody("a@example.com", false)).toBe("a@example.com is confirmed. Alert emails can now reach it.");
    const body = confirmedBody("a@example.com", true);
    expect(body).toMatch(/password and every signed-in device from before were removed/);
    expect(body).toMatch(/Set a new password or sign in with Google/);
    expect(body).not.toMatch(/[\u2013\u2014]/);
  });

  it("round-trips the sign-in intent through the main page URL", () => {
    expect(signInHref("forgot")).toBe("/?signin=forgot");
    expect(readSignInIntent("?signin=forgot")).toBe("forgot");
    expect(readSignInIntent("?signin=register&x=1")).toBe("register");
    expect(readSignInIntent("?signin=admin")).toBeNull();
    expect(readSignInIntent("")).toBeNull();
  });

  it("reads server error codes", () => {
    expect(errorCode(new ApiError(400, "x", { error: "x", code: "expired" }))).toBe("expired");
    expect(errorCode(new ApiError(400, "x", { error: "x" }))).toBeUndefined();
    expect(errorCode(new Error("x"))).toBeUndefined();
  });
});

describe("account change across tabs", () => {
  it("tells listeners in other tabs (other channel instances) that the account changed", async () => {
    const heard = new Promise<boolean>((resolve) => {
      const stop = onAccountChange(() => {
        stop();
        resolve(true);
      });
      setTimeout(() => {
        stop();
        resolve(false);
      }, 2000);
    });
    announceAccountChange();
    expect(await heard).toBe(true);
  });
});
describe("confirm page plan", () => {
  it("confirms straight away when the server says so (a session of the account is present)", () => {
    expect(planConfirm({ status: "valid", email: "a@example.com", action: "confirm" })).toEqual({ kind: "confirm" });
  });

  it("treats a server that sends no action as confirm, like before", () => {
    expect(planConfirm({ status: "valid" })).toEqual({ kind: "confirm" });
  });

  it("asks for a choice, offering the password while tries are left", () => {
    expect(planConfirm({ status: "valid", email: "a@example.com", action: "choose", passwordAttemptsLeft: 5 })).toEqual({
      kind: "choose",
      email: "a@example.com",
      offerPassword: true,
      attemptsLeft: 5,
    });
  });

  it("offers only the second action when no tries are left", () => {
    const plan = planConfirm({ status: "valid", email: "a@example.com", action: "choose", passwordAttemptsLeft: 0 });
    expect(plan).toMatchObject({ kind: "choose", offerPassword: false, attemptsLeft: 0 });
  });

  it("treats a missing or odd count as no tries (the safer side)", () => {
    expect(planConfirm({ status: "valid", action: "choose" })).toMatchObject({ offerPassword: false });
    expect(planConfirm({ status: "valid", action: "choose", passwordAttemptsLeft: -2 })).toMatchObject({ attemptsLeft: 0 });
  });

  it("shows a problem for any link that is not valid", () => {
    expect(planConfirm({ status: "used" })).toEqual({ kind: "problem", state: "used" });
    expect(planConfirm({ status: "expired" })).toEqual({ kind: "problem", state: "expired" });
    expect(planConfirm({ status: "unknown" })).toEqual({ kind: "problem", state: "unknown" });
  });

  it("reads the tries left from an error body", () => {
    expect(attemptsLeftFrom({ code: "wrong_password", passwordAttemptsLeft: 3 })).toBe(3);
    expect(attemptsLeftFrom({ passwordAttemptsLeft: -1 })).toBe(0);
    expect(attemptsLeftFrom({ passwordAttemptsLeft: "3" })).toBeUndefined();
    expect(attemptsLeftFrom(undefined)).toBeUndefined();
  });

  it("words the wrong-password line by tries left, in plain words without dashes", () => {
    expect(wrongPasswordMessage(4)).toMatch(/4 tries left/);
    expect(wrongPasswordMessage(1)).toMatch(/1 try left/);
    expect(wrongPasswordMessage(0)).toMatch(/no tries left/);
    expect(wrongPasswordMessage(0)).toMatch(/did not create this account/);
    expect(wrongPasswordMessage(undefined)).toMatch(/isn't the password/);
    for (const n of [0, 1, 4, undefined]) expect(wrongPasswordMessage(n)).not.toMatch(/[\u2013\u2014]/);
    expect(CHOICE_PASSWORD_LABEL).toBe("Enter your password to confirm");
    expect(CHOICE_NOT_MINE_LABEL).toBe("I did not create this account");
  });
});

describe("reset mail delay note", () => {
  it("is plain copy that tells the visitor to try again later", () => {
    expect(RESET_MAIL_DELAY_NOTE).toBe("If you do not get the email within a few minutes, try again later.");
    expect(RESET_MAIL_DELAY_NOTE).not.toMatch(/[\u2013\u2014]/);
  });
});
