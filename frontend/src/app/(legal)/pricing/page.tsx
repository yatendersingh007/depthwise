import type { Metadata } from "next";
import LegalPage, { Section } from "@/components/legal/LegalPage";
import { SITE, TERMS_VERSION } from "@/lib/site";

export const metadata: Metadata = {
  title: `Pricing · ${SITE.name}`,
  description: `Plans and pricing for ${SITE.name}.`,
  robots: { index: false, follow: true },
};

export default function PricingPage() {
  return (
    <LegalPage title="Pricing" updated={TERMS_VERSION}>
      <Section title="Free">
        <p>
          Charts, indicators, drawings, layouts of up to 8 charts, alerts, the screener, paper trading and the strategy tester are free,
          with limits that the Plans view in the app shows. No card is needed.
        </p>
      </Section>
      <Section title="Paid plans">
        <p>Paid plans are coming soon. Prices, billing periods and taxes will be listed here before anything is on sale.</p>
      </Section>
    </LegalPage>
  );
}
