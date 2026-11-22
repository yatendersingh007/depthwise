import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";
// Same defaults as src/lib/api.ts; the page may only talk to its own origin and the API.
const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const wsUrl = process.env.NEXT_PUBLIC_WS_URL ?? apiUrl.replace(/^http/, "ws") + "/ws";
const originOf = (url: string) => new URL(url).origin;

const policy = (directives: Record<string, string[]>) =>
  Object.entries(directives)
    .map(([name, sources]) => [name, ...sources].join(" "))
    .join("; ");

const pagePolicy = policy({
  "default-src": ["'self'"],
  // Next's App Router streams inline bootstrap scripts; React's dev tooling needs eval.
  "script-src": ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : [])],
  "style-src": ["'self'", "'unsafe-inline'"],
  "img-src": ["'self'", "blob:", "data:"],
  "font-src": ["'self'", "data:"],
  "connect-src": ["'self'", originOf(apiUrl), originOf(wsUrl), ...(isDev ? ["ws:"] : [])],
  "worker-src": ["'self'", "blob:"],
  "object-src": ["'none'"],
  "base-uri": ["'self'"],
  "form-action": ["'self'", originOf(apiUrl)],
  "frame-ancestors": ["'none'"],
});

/**
 * A dedicated worker is governed by the CSP of its own script response, not the page's. The only
 * worker built from /_next/static is the strategy sandbox (lib/strategy/strategy.worker.ts): it may
 * load its own chunks and compile user scripts, but never reach the network, which also stops
 * `import("https://…")`, the one request API it cannot delete. Browsers ignore CSP on responses
 * loaded as ordinary <script> tags, so the rest of the bundle is unaffected.
 */
const workerPolicy = policy({
  "default-src": ["'none'"],
  "script-src": ["'self'", "'unsafe-eval'"],
  "connect-src": ["'none'"],
});

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The dev-only route badge sat on the footer credits (bottom-right) or the dock tabs (bottom-left)
  // and the top corners hold the toolbar and account menu, so it is off; build and runtime errors
  // still show in the dev overlay.
  devIndicators: false,

  // The Docker image sets NEXT_OUTPUT=standalone for a self-contained server.js; Vercel and local builds don't need it.
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const } : {}),
  headers() {
    return [
      { source: "/:path*", headers: [{ key: "Content-Security-Policy", value: pagePolicy }] },
      // Listed last so it replaces the page policy on these paths.
      { source: "/_next/static/:path*", headers: [{ key: "Content-Security-Policy", value: workerPolicy }] },
    ];
  },
};

export default nextConfig;
