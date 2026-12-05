import type { Metadata } from "next";
import LegalPage, { Section } from "@/components/legal/LegalPage";
import { SITE, TERMS_VERSION } from "@/lib/site";

export const metadata: Metadata = {
  title: `Refund policy · ${SITE.name}`,
  description: `Refund policy for ${SITE.name} paid plans.`,
  robots: { index: false, follow: true },
};

export default function RefundPage() {
  return (
    <LegalPage title="Refund policy" updated={TERMS_VERSION}>
      <Section title="Today">
        <p>No paid plan is on sale yet, so there is nothing to refund. The Free plan costs nothing.</p>
      </Section>
      <Section title="When paid plans open">
        <p>[To be written: the refund window, how to ask, how a refund is paid, what happens to the plan after a refund, and who handles payments and receipts.]</p>
      </Section>
    </LegalPage>
  );
}
