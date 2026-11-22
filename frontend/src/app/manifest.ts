import type { MetadataRoute } from "next";

/** Install metadata (home-screen name and the "Strata" icons from public/brand). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Depthwise",
    short_name: "Depthwise",
    description: "Crypto charts, order flow and market depth.",
    start_url: "/",
    display: "standalone",
    background_color: "#0B0F19",
    theme_color: "#0B0F19",
    icons: [
      { src: "/brand/depthwise-icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/depthwise-icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/brand/depthwise-icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
  };
}
