import type { ErrorRequestHandler, RequestHandler } from "express";
import { requestIdOf } from "./requestLog.js";

interface HttpishError {
  status?: unknown;
  type?: unknown;
  message?: unknown;
  stack?: unknown;
}

/** Messages for body-parser failures, which otherwise echo parser internals. */
const PARSER_MESSAGES: Record<string, string> = {
  "entity.parse.failed": "Invalid JSON body",
  "entity.too.large": "Request body too large",
  "encoding.unsupported": "Unsupported content encoding",
  "charset.unsupported": "Unsupported charset",
};

/**
 * Last-resort handler: 4xx errors that carry a status (body-parser, http-errors) keep it;
 * anything else is a 500 with a generic message and a structured log line. Every error
 * body is `{ error, requestId }` so a user report can be matched to the log.
 */
export const errorHandler: ErrorRequestHandler = (err: HttpishError | undefined, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = typeof err?.status === "number" && err.status >= 400 && err.status < 500 ? err.status : 500;
  const requestId = requestIdOf(req);
  if (status === 500) {
    console.error(
      JSON.stringify({
        level: "error",
        msg: "unhandled error",
        id: requestId,
        method: req.method,
        path: req.originalUrl.split("?")[0],
        error: String(err?.message ?? err),
        stack: typeof err?.stack === "string" ? err.stack : undefined,
      }),
    );
  }
  const message =
    status === 500
      ? "Internal server error"
      : (typeof err?.type === "string" && PARSER_MESSAGES[err.type]) || String(err?.message ?? "Bad request");
  res.status(status).json({ error: message, requestId });
};

/** JSON 404 for unknown routes instead of Express's HTML page. */
export const notFound: RequestHandler = (req, res) => {
  res.status(404).json({ error: "Not found", requestId: requestIdOf(req) });
};
