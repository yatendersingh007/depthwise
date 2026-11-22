import type { Metadata } from "next";
import ResetPasswordView from "@/features/account-ui/links/ResetPasswordView";

// Opened from the reset email. The token travels in the URL fragment and is read in the browser,
// so this page is static and never sees it on the server.
export const metadata: Metadata = {
  title: "Choose a new password · TradeView",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ResetPasswordPage() {
  return <ResetPasswordView />;
}
