import type { IncomingMessage } from "node:http";
import type { Express } from "express";

/**
 * The client address of a raw request (e.g. a WebSocket upgrade) exactly as `req.ip` would
 * compute it in `app`, so the app's "trust proxy" setting applies outside Express routes too.
 */
export function clientIpResolver(app: Express): (req: IncomingMessage) => string {
  return (req) => {
    const view = Object.create(app.request) as { app: Express; headers: IncomingMessage["headers"]; socket: IncomingMessage["socket"]; ip?: string };
    view.app = app;
    view.headers = req.headers;
    view.socket = req.socket;
    return view.ip ?? req.socket.remoteAddress ?? "";
  };
}
