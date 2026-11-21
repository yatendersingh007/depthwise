import { randomUUID } from "node:crypto";
import type { Request, RequestHandler } from "express";

const INCOMING_ID = /^[\w.:-]{1,64}$/;
const requestIds = new WeakMap<Request, string>();

/** The id assigned by `requestContext`, also sent back as X-Request-Id. */
export const requestIdOf = (req: Request) => requestIds.get(req);

/**
 * Tags every request with an id (reusing a proxy's X-Request-Id when it looks sane) and,
 * when `log` is on, writes one JSON line per finished request. Only the path is logged,
 * never the query string, which can carry OAuth codes.
 */
export function requestContext(opts: { log: boolean }): RequestHandler {
  return (req, res, next) => {
    const incoming = req.get("x-request-id");
    const id = incoming && INCOMING_ID.test(incoming) ? incoming : randomUUID();
    requestIds.set(req, id);
    res.setHeader("X-Request-Id", id);
    if (opts.log) {
      const start = process.hrtime.bigint();
      res.on("finish", () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        console.log(
          JSON.stringify({
            level: "info",
            msg: "request",
            id,
            method: req.method,
            path: req.originalUrl.split("?")[0],
            status: res.statusCode,
            ms: Math.round(ms * 10) / 10,
            ip: req.ip,
          }),
        );
      });
    }
    next();
  };
}
