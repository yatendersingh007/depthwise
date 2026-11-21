import { BINANCE_REST } from "../config.js";
import type { WeightBudget } from "./budget.js";

export class UpstreamError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "UpstreamError";
  }
}

export type FetchJson = <T>(path: string) => Promise<T>;

const TIMEOUT_MS = 10_000;

/**
 * GET against Binance REST that reports the IP's used weight to `budget` and pauses it on
 * 429 (rate limited) or 418 (IP banned), honouring Retry-After.
 */
export function binanceFetcher(budget: WeightBudget, base = BINANCE_REST, now: () => number = Date.now): FetchJson {
  return async <T>(path: string): Promise<T> => {
    const res = await fetch(`${base}${path}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    const used = Number(res.headers.get("x-mbx-used-weight-1m"));
    if (Number.isFinite(used)) budget.observeServerWeight(used);
    if (res.status === 429 || res.status === 418) {
      const retryAfter = Number(res.headers.get("retry-after"));
      budget.pause(now() + (Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 60_000));
    }
    if (!res.ok) throw new UpstreamError(res.status, `Binance ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return (await res.json()) as T;
  };
}
