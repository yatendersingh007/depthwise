import type { NextConfig } from "next";
import { pagePolicy, workerPolicy } from "./src/lib/csp";
import { SECURITY_HEADERS } from "./src/lib/securityHeaders";
import { siteUrlConfigured } from "./src/lib/site";

const isDev = process.env.NODE_ENV !== "production";
// Same defaults as src/lib/api.ts; the page may only talk to its own origin and the API.
const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const wsUrl = process.env.NEXT_PUBLIC_WS_URL ?? apiUrl.replace(/^http/, "ws") + "/ws";

// Canonical links, the sitemap and share images need the public address. A release build sets REQUIRE_SITE_URL=1 and fails without it.
if (!isDev && !siteUrlConfigured(process.env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, ""))) {
  const message = "NEXT_PUBLIC_SITE_URL is not a public address (unset or localhost): canonical links, the sitemap and share images would point at localhost.";
  if (process.env.REQUIRE_SITE_URL === "1") throw new Error(message);
  console.warn(`[seo] ${message}`);
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // No `X-Powered-By: Next.js` header, and no browser source maps in production builds.
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  // The dev-only route badge sat on the footer credits (bottom-right) or the dock tabs (bottom-left)
  // and the top corners hold the toolbar and account menu, so it is off; build and runtime errors
  // still show in the dev overlay.
  devIndicators: false,

  // The Docker image sets NEXT_OUTPUT=standalone for a self-contained server.js; Vercel and local builds don't need it.
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const } : {}),
  headers() {
    return [
      // The policy (and the payment checkouts it allows) lives in src/lib/csp.ts (tested in csp.test.ts).
      { source: "/:path*", headers: [{ key: "Content-Security-Policy", value: pagePolicy({ isDev, apiUrl, wsUrl }) }, ...SECURITY_HEADERS] },
      // Listed last so it replaces the page policy on these paths.
      { source: "/_next/static/:path*", headers: [{ key: "Content-Security-Policy", value: workerPolicy() }] },
    ];
  },
};

export default nextConfig;
