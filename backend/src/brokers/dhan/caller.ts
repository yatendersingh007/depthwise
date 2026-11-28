import { AsyncLocalStorage } from "node:async_hooks";
import type { Request } from "express";

/**
 * Who a Dhan upstream call is made for. With the licensed public feed on, every visitor is served from
 * the owner's one login, so its tight upstream budgets (session.ts) are shared; this says whose request
 * is spending them:
 *   - "anonymous": a visitor with no session. May use at most ANONYMOUS_SHARE of each budget.
 *   - "member": a signed-in user who is not the owner.
 *   - "owner": the account holder (service.ts isOwner). Never charged against the anonymous share.
 *   - "system": the server's own work (the periodic snapshot, previous-close keeper, a topic only the server opened);
 *     a live feed seed takes the class of the visitor who opened its topic (service.ts markAnonymous).
 */
export type Caller = "anonymous" | "member" | "owner" | "system";

/** The most of each Dhan budget (quote, data) that anonymous visitors may use together. */
export const ANONYMOUS_SHARE = 0.5;

/** One HTTP request's identity (worked out lazily, once) and the upstream calls it made. */
export interface CallerScope {
  caller(): Caller;
  /** Upstream calls this request caused (see charge()); the per IP limiter bills them (http/marketLimit.ts). */
  calls: number;
}

export function newScope(classify: () => Caller): CallerScope {
  let known: Caller | null = null;
  return {
    caller: () => (known ??= classify()),
    calls: 0,
  };
}

const store = new AsyncLocalStorage<CallerScope>();
const scopes = new WeakMap<Request, CallerScope>();

/** Runs `fn` (an Express handler chain) as `scope`, remembering it for the request. */
export function runInScope<T>(req: Request, scope: CallerScope, fn: () => T): T {
  scopes.set(req, scope);
  return store.run(scope, fn);
}

/** Runs `fn` outside any request's scope (timers started during a request must not inherit it). */
export const outsideScope = <T>(fn: () => T): T => store.exit(fn);

/** The caller of the code running now: the request's, or "system" when no request is behind it. */
export const currentCaller = (): Caller => store.getStore()?.caller() ?? "system";

/**
 * Runs `fn` (and the async work it starts) as `caller`, in a scope of its own. For work the server
 * starts on a visitor's behalf outside any request, such as a live feed seed (service.ts).
 */
export const asCaller = <T>(caller: Caller, fn: () => T): T => store.run(newScope(() => caller), fn);

/** Counts `n` upstream calls against the request being served (nothing outside a request). */
export function chargeUpstream(n: number): void {
  const s = store.getStore();
  if (s && n > 0) s.calls += n;
}

/** How many Dhan upstream calls `req` has caused so far (0 for a request that never reached Dhan). */
export const upstreamCallsOf = (req: Request): number => scopes.get(req)?.calls ?? 0;
