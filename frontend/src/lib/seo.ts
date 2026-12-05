import type { Metadata } from "next";
import { SITE } from "./site";

/** "Page title | Depthbeam": the brand is added in one place. */
export const withBrand = (title: string) => `${title} | ${SITE.name}`;

export interface PageSeo {
  /** Without the brand, which is added; the whole title stays under 60 characters. */
  title: string;
  /** Under 155 characters. */
  description: string;
  /** Path on this site, no query and no trailing slash ("/markets/crypto-spot"). */
  path: string;
  /** False keeps the page out of search results (it still follows links). Default true. */
  index?: boolean;
}

/** Title, description, canonical, Open Graph and Twitter card for one page. Share images come from the route's opengraph-image. */
export function pageMetadata({ title, description, path, index = true }: PageSeo): Metadata {
  const full = withBrand(title);
  return {
    title: full,
    description,
    alternates: { canonical: path },
    robots: index ? { index: true, follow: true } : { index: false, follow: true },
    openGraph: { type: "website", siteName: SITE.name, title: full, description, url: path },
    twitter: { card: "summary_large_image", title: full, description },
  };
}

/** Structured data as JSON for a script tag: "<" is escaped so the data can never close the tag. */
export const jsonLdText = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");
