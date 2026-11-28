import { alertService } from "../alerts/service.js";
import type { AppContext } from "../context.js";
import { createBillingService, type BillingService } from "./service.js";

export { billingSettingsFromEnv, DISABLED_BILLING, suggestCurrency, type BillingSettings } from "./config.js";
export { startBillingJobs, type BillingService } from "./service.js";

const services = new WeakMap<AppContext, BillingService>();

/** The billing service for this app context (one per context, built on first use). */
export function billingFor(ctx: AppContext): BillingService {
  let s = services.get(ctx);
  if (!s) {
    s = createBillingService(ctx.db, ctx.repos.users, ctx.billing, (userId) => alertService(ctx).enforcePlanLimit(userId));
    services.set(ctx, s);
  }
  return s;
}
