import type { MetadataRoute } from "next";
import { absoluteUrl, SITE } from "@/lib/site";

/** Crawlers may read the public pages; the API, shared reports and the account links are not for search. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/api/", "/lab/report/", "/reset-password", "/verify-email"] }],
    sitemap: absoluteUrl("/sitemap.xml"),
    host: SITE.url,
  };
}
