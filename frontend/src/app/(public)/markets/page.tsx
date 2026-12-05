import type { Metadata } from "next";
import JsonLd from "@/components/site/JsonLd";
import SiteShell from "@/components/site/SiteShell";
import styles from "@/components/site/site.module.css";
import { pageMetadata } from "@/lib/seo";
import { MARKETS, symbolsOf } from "@/lib/seoMarkets";
import { absoluteUrl, SITE } from "@/lib/site";

export const metadata: Metadata = pageMetadata({
  title: "Markets: crypto, US stock perpetuals, commodities",
  description: "Every market you can chart: crypto spot and perpetuals, US stock perpetuals, commodities and Indian markets, with the same tools on each.",
  path: "/markets",
});

export default function MarketsPage() {
  return (
    <SiteShell>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: SITE.name, item: absoluteUrl("/") },
            { "@type": "ListItem", position: 2, name: "Markets", item: absoluteUrl("/markets") },
          ],
        }}
      />
      <h1>Markets</h1>
      <p>
        {SITE.name} charts crypto, perpetual contracts on US shares and commodities, and Indian markets. Pick a market to see what is on it, or open the
        chart and search for anything.
      </p>
      <ul className={styles.grid}>
        {MARKETS.map((m) => {
          const count = symbolsOf(m.slug).length;
          return (
            <li key={m.slug}>
              <a className={styles.card} href={`/markets/${m.slug}`}>
                {m.name}
                <small>{count > 0 ? `${count} markets` : "Open the chart to browse"}</small>
              </a>
            </li>
          );
        })}
      </ul>
      <a className={styles.cta} href="/">
        Open the chart
      </a>
    </SiteShell>
  );
}
