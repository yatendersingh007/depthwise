import type { Metadata } from "next";
import LegalPage, { Section } from "@/components/legal/LegalPage";
import { SITE, TERMS_VERSION } from "@/lib/site";

export const metadata: Metadata = {
  title: `About · ${SITE.name}`,
  description: `What ${SITE.name} is and who runs it.`,
  robots: { index: false, follow: true },
};

export default function AboutPage() {
  return (
    <LegalPage title={`About ${SITE.name}`} updated={TERMS_VERSION}>
      <Section title="What it is">
        <p>
          {SITE.name} is a web charting platform for crypto, Indian markets and perpetual contracts on US shares and commodities. It has
          indicators, drawing tools, order flow and a liquidity heatmap, a strategy tester, alerts, paper trading and an AI analyst. Charts
          work without an account.
        </p>
      </Section>
      <Section title="Who runs it">
        <p>{SITE.legalEntity ? SITE.legalEntity : "[Who runs the service, and where, to be added before launch.]"}</p>
      </Section>
      <Section title="What it is not">
        <p>
          {SITE.name} shows market data and tools for analysis. It is not an investment adviser, a broker or an exchange, and nothing on it
          is a recommendation to buy or sell.
        </p>
      </Section>
    </LegalPage>
  );
}
