import type { MetadataRoute } from "next";
import { SITE } from "@/lib/site";

/** Install metadata (home-screen name and the "Cut D" icons from public/brand). */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: SITE.name,
    short_name: SITE.name,
    description: SITE.description,
    start_url: "/",
    display: "standalone",
    background_color: "#06070F",
    theme_color: "#06070F",
    icons: [
      { src: "/brand/depthbeam-icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/depthbeam-icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/brand/depthbeam-icon.svg", sizes: "any", type: "image/svg+xml" },
    ],
  };
}
