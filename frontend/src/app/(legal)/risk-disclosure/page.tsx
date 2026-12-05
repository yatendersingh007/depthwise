import type { Metadata } from "next";
import LegalPage, { Section } from "@/components/legal/LegalPage";
import { SITE, TERMS_VERSION } from "@/lib/site";

export const metadata: Metadata = {
  title: `Risk disclosure · ${SITE.name}`,
  description: `Trading risk and what ${SITE.name} is not.`,
  robots: { index: false, follow: true },
};

export default function RiskDisclosurePage() {
  return (
    <LegalPage title="Risk disclosure" updated={TERMS_VERSION}>
      <Section title="Trading can lose money">
        <p>[To be written by counsel: crypto, perpetual contracts and leveraged products are risky and can lose more than expected.]</p>
      </Section>
      <Section title="Not investment advice">
        <p>
          {SITE.name} is not an investment adviser and is not registered as one. Market data, indicators, backtests and AI answers are
          tools for information, not advice. [Final wording to be written by counsel.]
        </p>
      </Section>
      <Section title="Backtests and paper trading are simulations">
        <p>[To be written: simulated results have limits and do not predict real results.]</p>
      </Section>
      <Section title="Data may be delayed or wrong">
        <p>[To be written: data comes from third parties, may be delayed, incomplete or wrong.]</p>
      </Section>
    </LegalPage>
  );
}
