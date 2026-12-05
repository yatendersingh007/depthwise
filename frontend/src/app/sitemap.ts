import type { MetadataRoute } from "next";
import { MARKETS, SEO_SYMBOLS } from "@/lib/seoMarkets";
import { absoluteUrl } from "@/lib/site";

/** Only pages that may be indexed: the home page, the markets hub, each indexable market and every symbol page. */
export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: absoluteUrl("/"), priority: 1 },
    { url: absoluteUrl("/markets"), priority: 0.8 },
    ...MARKETS.filter((m) => m.indexable).map((m) => ({ url: absoluteUrl(`/markets/${m.slug}`), priority: 0.7 })),
    ...SEO_SYMBOLS.map((s) => ({ url: absoluteUrl(`/symbol/${s.slug}`), priority: 0.6 })),
  ];
}
