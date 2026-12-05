import type { Metadata } from "next";
import JsonLd from "@/components/site/JsonLd";
import { MARKETS } from "@/lib/seoMarkets";
import { absoluteUrl, SITE, SITE_TITLE } from "@/lib/site";

export const metadata: Metadata = {
  // "/?symbol=BTCUSDT" and every other query are the same page.
  alternates: { canonical: "/" },
  openGraph: { url: "/" },
};

/**
 * Wraps the chart app at "/". The app itself draws in the browser, so the server adds what a crawler or a
 * screen reader needs first: one heading, a few links into the public pages, and the structured data.
 */
export default function HomeLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <JsonLd
        data={[
          { "@context": "https://schema.org", "@type": "Organization", name: SITE.name, url: absoluteUrl("/"), logo: absoluteUrl("/brand/depthwise-icon-512.png") },
          { "@context": "https://schema.org", "@type": "WebSite", name: SITE.name, url: absoluteUrl("/") },
          {
            "@context": "https://schema.org",
            "@type": "SoftwareApplication",
            name: SITE.name,
            applicationCategory: "FinanceApplication",
            operatingSystem: "Web",
            description: SITE.description,
            url: absoluteUrl("/"),
            offers: { "@type": "Offer", price: "0", priceCurrency: "INR" },
          },
        ]}
      />
      <h1 className="sr-only">{SITE_TITLE}</h1>
      <nav className="sr-only" aria-label="Markets and information">
        <a href="/markets">Markets</a>
        {MARKETS.filter((m) => m.indexable).map((m) => (
          <a key={m.slug} href={`/markets/${m.slug}`}>
            {m.name}
          </a>
        ))}
        <a href="/pricing">Pricing</a>
        <a href="/terms">Terms</a>
        <a href="/privacy">Privacy</a>
        <a href="/contact">Contact</a>
      </nav>
      {children}
    </>
  );
}
