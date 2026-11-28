import { describe, expect, it } from "vitest";
import { signOut, type SignOutSteps } from "./signOut";

function steps(over: Partial<SignOutSteps> = {}) {
  const log: string[] = [];
  const s: SignOutSteps = {
    flushSync: async () => void log.push("flush"),
    removePush: async () => void log.push("removePush"),
    endServerSession: async () => void log.push("endSession"),
    stopSync: () => void log.push("stopSync"),
    hasUnsyncedChanges: () => false,
    clearLocal: () => void log.push("clearLocal"),
    ...over,
  };
  return { s, log };
}

describe("signOut", () => {
  it("syncs, unsubscribes this device from push while the session still works, ends the session, then clears synced local state", async () => {
    const { s, log } = steps();
    await signOut(s);
    expect(log).toEqual(["flush", "removePush", "endSession", "stopSync", "clearLocal"]);
  });

  it("keeps local state that could not be synced (offline) instead of destroying it", async () => {
    const { s, log } = steps({ hasUnsyncedChanges: () => true });
    await signOut(s);
    expect(log).toEqual(["flush", "removePush", "endSession", "stopSync"]);
  });

  it("still signs out when the final sync or the push unsubscribe fails", async () => {
    const { s, log } = steps({
      flushSync: async () => {
        throw new Error("offline");
      },
      removePush: async () => {
        throw new Error("no service worker");
      },
    });
    await signOut(s);
    expect(log).toEqual(["endSession", "stopSync", "clearLocal"]);
  });

  it("does not wait forever on a push unsubscribe that hangs", async () => {
    const { s, log } = steps({ removePush: () => new Promise<void>(() => {}) });
    await signOut(s, 20);
    expect(log).toContain("endSession");
    expect(log.at(-1)).toBe("clearLocal");
  });

  it("does not clear anything when ending the session fails, so the user can try again", async () => {
    const { s, log } = steps({
      endServerSession: async () => {
        throw new Error("server down");
      },
    });
    await expect(signOut(s)).rejects.toThrow("server down");
    expect(log).not.toContain("clearLocal");
  });
});
