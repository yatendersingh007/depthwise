import { dhanOwnerCredentials } from "../../config.js";
import type { DhanProfile } from "./client.js";
import { planState } from "./plan.js";

export interface PlanWatchOptions {
  /** Delay before the first check (default 60 s, so startup is not slowed down). */
  firstMs?: number;
  /** Gap between checks (default 24 h). */
  everyMs?: number;
  now?: () => number;
  warn?: (line: string) => void;
}

/**
 * Logs one warning line at startup and then daily while the owner's Dhan Data API plan ends within
 * 7 days or has ended, or when the profile cannot be read (an inactive plan answers DH-902). A line
 * carries only the state, the days left and a Dhan error code: never a token, a client id or a message.
 * Returns a function that stops both timers. A process without the owner login (none set, or another
 * process holds the lock) does nothing, so it never signs in.
 */
export function startPlanWatch(service: { ownerProfile(): Promise<DhanProfile | null> }, options: PlanWatchOptions = {}): () => void {
  const { firstMs = 60_000, everyMs = 24 * 3600_000, now = Date.now, warn = (line: string) => console.warn(line) } = options;
  const say = (line: string) => {
    try {
      warn(line);
    } catch {
      // A broken logger must not stop the watch.
    }
  };
  const run = async () => {
    try {
      if (!dhanOwnerCredentials()) return;
      const profile = await service.ownerProfile();
      if (!profile) return;
      const { state, days } = planState(profile.dataValidity, now());
      if (state === "soon") say(`[dhan] data plan ends in ${days} day${days === 1 ? "" : "s"}; renew it to keep Indian market data live`);
      else if (state === "ended") say("[dhan] data plan has ended; Indian market data will not load until it is renewed");
    } catch (err) {
      const code = (err as { dhanCode?: string | null } | null)?.dhanCode ?? "broker_error";
      say(`[dhan] could not read the data plan (${code}); check the Dhan login and Data API plan`);
    }
  };
  const first = setTimeout(() => void run(), firstMs);
  first.unref();
  const daily = setInterval(() => void run(), everyMs);
  daily.unref();
  return () => {
    clearTimeout(first);
    clearInterval(daily);
  };
}
