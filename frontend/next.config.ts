import type { NextConfig } from "next";
import { pagePolicy, workerPolicy } from "./src/lib/csp";

const isDev = process.env.NODE_ENV !== "production";
// Same defaults as src/lib/api.ts; the page may only talk to its own origin and the API.
const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const wsUrl = process.env.NEXT_PUBLIC_WS_URL ?? apiUrl.replace(/^http/, "ws") + "/ws";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Dev-only badge; bottom-left would cover the Strategy Tester tab.
  devIndicators: { position: "bottom-right" },
  // The Docker image sets NEXT_OUTPUT=standalone for a self-contained server.js; Vercel and local builds don't need it.
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const } : {}),
  headers() {
    return [
      // Policy and the TradingView widget allowance live in src/lib/csp.ts (tested in csp.test.ts).
      { source: "/:path*", headers: [{ key: "Content-Security-Policy", value: pagePolicy({ isDev, apiUrl, wsUrl }) }] },
      // Listed last so it replaces the page policy on these paths.
      { source: "/_next/static/:path*", headers: [{ key: "Content-Security-Policy", value: workerPolicy() }] },
    ];
  },
};

export default nextConfig;
