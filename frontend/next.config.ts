import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Dev-only badge; bottom-left would cover the Strategy Tester tab.
  devIndicators: { position: "bottom-right" },
};

export default nextConfig;
