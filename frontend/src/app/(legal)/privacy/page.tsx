import type { Metadata } from "next";
import LegalPage, { Section } from "@/components/legal/LegalPage";
import { SITE, TERMS_VERSION } from "@/lib/site";

export const metadata: Metadata = {
  title: `Privacy policy · ${SITE.name}`,
  description: `How ${SITE.name} handles personal data.`,
  robots: { index: false, follow: true },
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy policy" updated={TERMS_VERSION}>
      <Section title="What the service stores today">
        <p>This list describes how the app works now, so the final policy can be checked against it.</p>
        <ul>
          <li>Account: your email address, a display name, and either a password (stored as a one-way hash) or a link to your Google sign-in.</li>
          <li>When you accepted the Terms and the Privacy Policy, and which draft you saw.</li>
          <li>Synced data, if you sign in: layouts, drawings, watchlists, alerts, indicator templates, paper trading, strategies and settings.</li>
          <li>Alert delivery details you add: an alert email address, a Telegram chat, a browser push subscription, a webhook address.</li>
          <li>Keys you save: exchange API keys and AI provider keys, encrypted at rest and never shown again after saving.</li>
          <li>AI analyst: your question and the chart context (symbol, timeframe, the bars you selected or see, your indicator names) go to the AI provider. That is the service&apos;s own provider, or the provider whose key you saved, under that provider&apos;s data policy. Answer ratings keep only the rating, symbol, timeframe and tool names.</li>
          <li>Server logs: request paths, status, timing and IP address.</li>
        </ul>
      </Section>
      <Section title="Cookies and tracking">
        <p>
          One cookie keeps you signed in (httpOnly, set by the API). The app does not use advertising cookies or third-party analytics.
        </p>
      </Section>
      <Section title="Your choices">
        <p>You can delete your account and everything synced to it in Settings, Security. Signing out removes synced data from that browser.</p>
      </Section>
      <Section title="To be written by counsel">
        <p>[Legal basis and purposes, retention periods, sharing with processors, transfers, your rights and how to use them, the responsible entity, complaints.]</p>
      </Section>
    </LegalPage>
  );
}
