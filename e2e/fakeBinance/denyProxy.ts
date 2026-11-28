/**
 * A forward proxy that refuses everything and records where each request was headed.
 *
 *   E2E_DENY_PROXY_PORT=4298 E2E_DENY_PROXY_LOG=<file> npx tsx e2e/fakeBinance/denyProxy.ts
 *
 * playwright.config.ts starts it with E2E_BLOCK_BACKEND_NET=1 and sets it as the backend's HTTP(S)_PROXY
 * (Node's NODE_USE_ENV_PROXY), so any outbound request the backend makes except to localhost is answered
 * 502 and one line "host:port" is appended to the log. An empty log means the backend needed no network;
 * a Binance host in it would mean the fake was bypassed.
 */
import fs from "node:fs";
import http from "node:http";

const PORT = Number(process.env.E2E_DENY_PROXY_PORT ?? 4298);
const LOG = process.env.E2E_DENY_PROXY_LOG;

if (LOG) fs.writeFileSync(LOG, ""); // a fresh log per run

const note = (target: string) => {
  console.error(`[deny-proxy] blocked ${target}`);
  if (LOG) fs.appendFileSync(LOG, `${target}\n`);
};

const server = http.createServer((req, res) => {
  let target = req.url ?? "?";
  try {
    target = new URL(target).host;
  } catch {
    // keep the raw url
  }
  if (req.url === "/health") {
    res.writeHead(200).end("ok");
    return;
  }
  note(target);
  res.writeHead(502, { "content-type": "text/plain" }).end("blocked by the e2e deny proxy");
});
server.on("connect", (req, socket) => {
  note(req.url ?? "?");
  socket.end("HTTP/1.1 502 Blocked\r\nConnection: close\r\n\r\n");
});
server.listen(PORT, () => console.log(`[deny-proxy] listening on ${PORT}`));
process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
