import type { Metadata } from "next";
import { notFound } from "next/navigation";
import JsonLd from "@/components/site/JsonLd";
import SiteShell from "@/components/site/SiteShell";
import styles from "@/components/site/site.module.css";
import { pageMetadata } from "@/lib/seo";
import { symbolDescription, symbolFaq, symbolIntro, symbolTitle } from "@/lib/seoCopy";
import { chartLink, marketBySlug, relatedSymbols, SEO_SYMBOLS, symbolBySlug, symbolHeading } from "@/lib/seoMarkets";
import { absoluteUrl, SITE } from "@/lib/site";

export const dynamicParams = false;
export const generateStaticParams = () => SEO_SYMBOLS.map((s) => ({ symbol: s.slug }));

export async function generateMetadata({ params }: { params: Promise<{ symbol: string }> }): Promise<Metadata> {
  const s = symbolBySlug((await params).symbol);
  if (!s) return {};
  return pageMetadata({ title: symbolTitle(s), description: symbolDescription(s), path: `/symbol/${s.slug}` });
}

export default async function SymbolPage({ params }: { params: Promise<{ symbol: string }> }) {
  const s = symbolBySlug((await params).symbol);
  if (!s) notFound();
  const market = marketBySlug(s.market)!;
  const faq = symbolFaq(s);
  const related = relatedSymbols(s);
  const kind = s.market === "crypto-spot" ? "Spot pair" : s.market === "crypto-perpetuals" ? "Perpetual contract" : s.market === "commodities" ? "Commodity perpetual" : "Stock or fund perpetual";
  return (
    <SiteShell>
      <JsonLd
        data={[
          {
            "@context": "https://schema.org",
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: SITE.name, item: absoluteUrl("/") },
              { "@type": "ListItem", position: 2, name: "Markets", item: absoluteUrl("/markets") },
              { "@type": "ListItem", position: 3, name: market.name, item: absoluteUrl(`/markets/${market.slug}`) },
              { "@type": "ListItem", position: 4, name: s.name, item: absoluteUrl(`/symbol/${s.slug}`) },
            ],
          },
          {
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: faq.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
          },
        ]}
      />
      <p className={styles.crumbs}>
        <a href="/markets">Markets</a> / <a href={`/markets/${market.slug}`}>{market.name}</a> / {s.name}
      </p>
      <h1>{symbolHeading(s)} chart</h1>
      {symbolIntro(s).map((p) => (
        <p key={p}>{p}</p>
      ))}
      <a className={styles.cta} href={chartLink(s.id)}>
        Open the {s.code} chart
      </a>
      <h2>At a glance</h2>
      <dl className={styles.facts}>
        <dt>Market</dt>
        <dd>{s.name}</dd>
        <dt>Type</dt>
        <dd>{kind}</dd>
        <dt>Quoted in</dt>
        <dd>USDT</dd>
        <dt>Timeframes</dt>
        <dd>1 minute to 1 month</dd>
        <dt>On the chart</dt>
        <dd>Indicators, drawing tools, order flow, liquidity heatmap, alerts</dd>
      </dl>
      <h2>Questions</h2>
      <dl className={styles.faq}>
        {faq.map((f) => (
          <div key={f.q}>
            <dt>{f.q}</dt>
            <dd>{f.a}</dd>
          </div>
        ))}
      </dl>
      <h2>More markets</h2>
      <ul className={styles.grid}>
        {related.map((r) => (
          <li key={r.slug}>
            <a className={styles.card} href={`/symbol/${r.slug}`}>
              {r.name}
              <small>{r.code}</small>
            </a>
          </li>
        ))}
      </ul>
    </SiteShell>
  );
}
