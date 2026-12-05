import { describe, expect, it } from "vitest";
import { analystAccess } from "./freeRequest";

const free = (over: Partial<{ used: boolean; available: boolean; paused: boolean; emailRequired: boolean }> = {}) => ({ used: false, available: true, paused: false, ...over });
const key = (over: Partial<{ present: boolean; alwaysUse: boolean }> = {}) => ({ available: true, present: true, alwaysUse: false, provider: "OpenRouter", ...over });

describe("analystAccess", () => {
  it("knows nothing before the status is loaded or while signed out", () => {
    expect(analystAccess(null, null)).toBeNull();
  });

  it("keeps the composer open while the free answer is there", () => {
    expect(analystAccess(free(), key({ present: false }))).toMatchObject({ kind: "free_left", blocked: false, ownKeyAnswers: false });
  });

  it("uses the user's key once the free answer is used, or always when they ask", () => {
    expect(analystAccess(free({ used: true, available: false }), key())).toMatchObject({ kind: "own_key", blocked: false, ownKeyAnswers: true });
    expect(analystAccess(free(), key({ alwaysUse: true }))).toMatchObject({ kind: "own_key", ownKeyAnswers: true });
  });

  it("asks for a key when the free answer is used and there is none", () => {
    expect(analystAccess(free({ used: true, available: false }), key({ present: false }))).toMatchObject({ kind: "needs_key", blocked: true, paused: false });
  });

  it("asks for the email to be confirmed before the free answer, unless the user's own key can answer", () => {
    expect(analystAccess(free({ available: false, emailRequired: true }), key({ present: false }))).toMatchObject({ kind: "confirm_email", blocked: true });
    expect(analystAccess(free({ available: false, emailRequired: true }), key())).toMatchObject({ kind: "own_key", blocked: false });
  });

  it("says paused, not used, when the server-wide cap is reached before the account's free answer", () => {
    expect(analystAccess(free({ available: false, paused: true }), key({ present: false }))).toMatchObject({ kind: "paused", blocked: true, paused: true });
    // A key still answers while the free answer is paused.
    expect(analystAccess(free({ available: false, paused: true }), key())).toMatchObject({ kind: "own_key", blocked: false });
  });
});
