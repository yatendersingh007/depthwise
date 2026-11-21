import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Dev-only badge; bottom-left would cover the Strategy Tester tab.
  devIndicators: { position: "bottom-right" },
  // The Docker image sets NEXT_OUTPUT=standalone for a self-contained server.js; Vercel and local builds don't need it.
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const } : {}),
};

export default nextConfig;
