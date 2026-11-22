import { BINANCE_REST } from "../config.js";
import { parseRetryAfter } from "../exchanges/breaker.js";
import { getJson, UpstreamError } from "../exchanges/http.js";
import type { WeightBudget } from "./budget.js";

/** The screener's upstream failures are the shared venue errors (status 400 = unknown symbol). */
export { UpstreamError };

export type FetchJson = <T>(path: string) => Promise<T>;

/**
 * GET against Binance REST through exchanges/http.ts getJson (data-arch-1), so the screener's
 * background refresh shares the Binance breaker with the charts, the alert engine and the AI
 * tools: once any caller hits a 429/418, the screener stops too, and vice versa. On top of that it
 * reports the IP's used weight to the screener's own background `budget` and pauses it on 429/418,
 * honouring Retry-After.
 */
export function binanceFetcher(budget: WeightBudget, base = BINANCE_REST, now: () => number = Date.now): FetchJson {
  const onResponse = (status: number, headers: Headers) => {
    const used = Number(headers.get("x-mbx-used-weight-1m"));
    if (headers.has("x-mbx-used-weight-1m") && Number.isFinite(used)) budget.observeServerWeight(used);
    if (status === 429 || status === 418) {
      const wait = parseRetryAfter(headers.get("retry-after"), now()) ?? 60_000;
      budget.pause(now() + Math.max(wait, 1000));
    }
  };
  return <T>(path: string) => getJson<T>("Binance", `${base}${path}`, { priority: "background", onResponse });
}
