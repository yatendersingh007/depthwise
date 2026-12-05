import type { Metadata } from "next";
import LegalPage, { Section } from "@/components/legal/LegalPage";
import { SITE, TERMS_VERSION } from "@/lib/site";

export const metadata: Metadata = {
  title: `Contact · ${SITE.name}`,
  description: `How to reach ${SITE.name}.`,
  robots: { index: false, follow: true },
};

export default function ContactPage() {
  return (
    <LegalPage title="Contact" updated={TERMS_VERSION}>
      <Section title="Email">
        {SITE.contactEmail ? (
          <p>
            <a href={`mailto:${SITE.contactEmail}`}>{SITE.contactEmail}</a>
          </p>
        ) : (
          <p>[Support email to be set before launch.]</p>
        )}
      </Section>
      <Section title="Who runs the service">
        <p>{SITE.legalEntity ? SITE.legalEntity : "[Business name and registered address to be added.]"}</p>
      </Section>
    </LegalPage>
  );
}
