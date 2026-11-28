import { describe, expect, it } from "vitest";
import {
  BACKOFF_MAX_MS,
  BACKOFF_START_MS,
  GRACE_MS,
  QUICK_RETRY_MS,
  closed,
  connecting,
  graceLeftMs,
  indicatorText,
  initialConn,
  isReconnecting,
  nextRetry,
  opened,
  quickRetry,
} from "./connection";

const T0 = 1_000_000;

describe("grace period", () => {
  it("shows nothing for a brief drop", () => {
    const s = closed(opened(), T0);
    expect(isReconnecting(s, T0)).toBe(false);
    expect(isReconnecting(s, T0 + GRACE_MS - 1)).toBe(false);
    expect(indicatorText(s, T0 + 500)).toBeNull();
  });

  it("shows Reconnecting... once the socket has been down for the grace period", () => {
    const s = closed(opened(), T0);
    expect(isReconnecting(s, T0 + GRACE_MS)).toBe(true);
    expect(indicatorText(s, T0 + GRACE_MS + 1)).toBe("Reconnecting...");
  });

  it("counts the down time from the first drop, across failed attempts", () => {
    let s = closed(opened(), T0);
    s = closed(connecting(s), T0 + 1000);
    s = closed(connecting(s), T0 + 1900);
    expect(s.downSince).toBe(T0);
    expect(isReconnecting(s, T0 + 2100)).toBe(true);
  });

  it("clears as soon as the socket is back", () => {
    const s = opened();
    expect(s.downSince).toBeNull();
    expect(indicatorText(s, T0 + 60_000)).toBeNull();
    expect(graceLeftMs(s, T0)).toBeNull();
  });

  it("says how long until the indicator is due", () => {
    const s = closed(opened(), T0);
    expect(graceLeftMs(s, T0 + 500)).toBe(GRACE_MS - 500);
    expect(graceLeftMs(s, T0 + GRACE_MS)).toBeNull();
  });

  it("says Connecting... when the socket never opened", () => {
    const s = initialConn(T0);
    expect(indicatorText(s, T0 + 1000)).toBeNull();
    expect(indicatorText(s, T0 + GRACE_MS)).toBe("Connecting...");
  });
});

describe("reconnect backoff", () => {
  it("doubles the wait per failed attempt up to the cap", () => {
    let s = closed(opened(), T0);
    const waits: number[] = [];
    for (let i = 0; i < 7; i++) {
      const r = nextRetry(s);
      waits.push(r.delayMs);
      s = closed(connecting(r.state), T0);
    }
    expect(waits).toEqual([BACKOFF_START_MS, 2000, 4000, 8000, BACKOFF_MAX_MS, BACKOFF_MAX_MS, BACKOFF_MAX_MS]);
  });

  it("starts over after the socket opens", () => {
    let s = closed(opened(), T0);
    s = nextRetry(nextRetry(s).state).state;
    expect(s.retryMs).toBe(4000);
    s = closed(opened(), T0 + 10_000);
    expect(nextRetry(s).delayMs).toBe(BACKOFF_START_MS);
  });

  it("retries quickly after a deliberate reconnect, then backs off from there", () => {
    const s = quickRetry(closed(opened(), T0));
    const first = nextRetry(s);
    expect(first.delayMs).toBe(QUICK_RETRY_MS);
    expect(nextRetry(first.state).delayMs).toBe(QUICK_RETRY_MS * 2);
  });
});
