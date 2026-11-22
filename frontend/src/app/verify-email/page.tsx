import type { Metadata } from "next";
import VerifyEmailView from "@/features/account-ui/links/VerifyEmailView";

// Opened from the confirmation email. The token travels in the URL fragment and is read in the
// browser, so this page is static and never sees it on the server.
export const metadata: Metadata = {
  title: "Confirm your email · TradeView",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function VerifyEmailPage() {
  return <VerifyEmailView />;
}
