import type { Metadata } from "next";
import LegalPage, { Section } from "@/components/legal/LegalPage";
import { SITE, TERMS_VERSION } from "@/lib/site";

export const metadata: Metadata = {
  title: `Terms of use · ${SITE.name}`,
  description: `Terms of use for ${SITE.name}.`,
  robots: { index: false, follow: true },
};

export default function TermsPage() {
  return (
    <LegalPage title="Terms of use" updated={TERMS_VERSION}>
      <Section title="What the service is">
        <p>
          {SITE.name} is a web charting and market analysis app. It shows market data, indicators, drawings, alerts, a screener, paper
          trading, a strategy tester and an AI analyst. You can use charts without an account. An account syncs your layouts, drawings,
          watchlists, alerts and settings across devices.
        </p>
      </Section>
      <Section title="Your account">
        <p>[To be written: who may open an account, keeping the password safe, closing an account. You can delete your account yourself in Settings, Security.]</p>
      </Section>
      <Section title="Plans and payment">
        <p>[To be written: the Free plan, paid plans, billing, renewal and cancellation. Paid plans are not on sale yet. See Pricing and Refunds.]</p>
      </Section>
      <Section title="Not investment advice">
        <p>[To be written by counsel: market data, indicators, backtests, paper trading and AI answers are tools for information, not advice.]</p>
      </Section>
      <Section title="Market data">
        <p>[To be written: data comes from third parties, may be delayed, incomplete or wrong, and is provided as is.]</p>
      </Section>
      <Section title="Acceptable use">
        <p>[To be written: no abuse of the service, no automated bulk access, no resale of the data.]</p>
      </Section>
      <Section title="Liability and changes">
        <p>[To be written: limits of liability, changes to the service and to these terms, governing law.]</p>
      </Section>
      <Section title="Contact">
        <p>
          Questions about these terms: <a href="/contact">contact page</a>.
        </p>
      </Section>
    </LegalPage>
  );
}
