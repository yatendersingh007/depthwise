import type { RequestHandler } from "express";

export interface RequestLimits {
  /** Upper bound for any request body; individual routes set tighter body-parser limits. */
  maxBodyBytes: number;
  maxUrlLength: number;
}

/**
 * Cheap guard that runs before routing: rejects oversized URLs (414) and bodies whose
 * declared Content-Length exceeds the global cap (413), without reading the body.
 * Chunked bodies are still bounded by each route's express.json limit.
 */
export function limitRequestSize(limits: RequestLimits): RequestHandler {
  return (req, res, next) => {
    if (req.originalUrl.length > limits.maxUrlLength) {
      res.status(414).json({ error: "URL too long" });
      return;
    }
    const length = Number(req.get("content-length") ?? 0);
    if (length > limits.maxBodyBytes) {
      res.status(413).json({ error: "Request body too large" });
      return;
    }
    next();
  };
}
