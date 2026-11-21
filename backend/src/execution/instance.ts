import type { AppContext } from "../context.js";
import { settingsFromEnv } from "./config.js";
import { ExecutionService } from "./service.js";

const services = new WeakMap<AppContext, ExecutionService>();

/** The one ExecutionService per app context, shared by the REST router and the WS channel. */
export function executionServiceFor(ctx: AppContext): ExecutionService {
  let service = services.get(ctx);
  if (!service) services.set(ctx, (service = new ExecutionService(ctx.db, settingsFromEnv())));
  return service;
}
