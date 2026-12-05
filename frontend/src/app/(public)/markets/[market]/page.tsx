import type { Metadata } from "next";
import { notFound } from "next/navigation";
import JsonLd from "@/components/site/JsonLd";
import SiteShell from "@/components/site/SiteShell";
import styles from "@/components/site/site.module.css";
import { pageMetadata } from "@/lib/seo";
import { marketBySlug, MARKETS, symbolsOf } from "@/lib/seoMarkets";
import { absoluteUrl, SITE } from "@/lib/site";

export const dynamicParams = false;
export const generateStaticParams = () => MARKETS.map((m) => ({ market: m.slug }));

export async function generateMetadata({ params }: { params: Promise<{ market: string }> }): Promise<Metadata> {
  const m = marketBySlug((await params).market);
  if (!m) return {};
  return pageMetadata({ title: m.title, description: m.description, path: `/markets/${m.slug}`, index: m.indexable });
}

export default async function MarketPage({ params }: { params: Promise<{ market: string }> }) {
  const m = marketBySlug((await params).market);
  if (!m) notFound();
  const symbols = symbolsOf(m.slug);
  return (
    <SiteShell>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: SITE.name, item: absoluteUrl("/") },
            { "@type": "ListItem", position: 2, name: "Markets", item: absoluteUrl("/markets") },
            { "@type": "ListItem", position: 3, name: m.name, item: absoluteUrl(`/markets/${m.slug}`) },
          ],
        }}
      />
      <p className={styles.crumbs}>
        <a href="/markets">Markets</a> / {m.name}
      </p>
      <h1>{m.name}</h1>
      {m.intro.map((p) => (
        <p key={p}>{p}</p>
      ))}
      {symbols.length > 0 && (
        <>
          <h2>Markets</h2>
          <ul className={styles.grid}>
            {symbols.map((s) => (
              <li key={s.slug}>
                <a className={styles.card} href={`/symbol/${s.slug}`}>
                  {s.name}
                  <small>{s.code}</small>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
      <a className={styles.cta} href="/">
        Open the chart
      </a>
    </SiteShell>
  );
}
