import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import Script from "next/script";
import { AuthProvider } from "@/hooks/useAuth";
import { THEME_BOOT_SCRIPT, THEME_COLORS } from "@/lib/themeBoot";
import "./globals.css";

const sans = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

const DESCRIPTION = "Charts for crypto, Indian markets and US stock perpetuals, with order flow, a liquidity heatmap, Strategy Lab and an AI analyst.";

export const metadata: Metadata = {
  // Absolute URLs for the share image (app/opengraph-image.png). Set NEXT_PUBLIC_SITE_URL in production.
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: "Depthwise: charts for crypto, India and US stock perpetuals",
  // No exchange names here: venues are credited beside their data, never used for marketing.
  description: DESCRIPTION,
  applicationName: "Depthwise",
  openGraph: { type: "website", siteName: "Depthwise", title: "Depthwise", description: DESCRIPTION },
  twitter: { card: "summary_large_image", title: "Depthwise", description: DESCRIPTION },
};

// Initial fallback only: the boot script and setTheme() repoint these at the in-app theme.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: dark)", color: THEME_COLORS.dark },
    { media: "(prefers-color-scheme: light)", color: THEME_COLORS.light },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // data-theme is set before paint by the boot script, so it differs from the server render.
    <html lang="en" data-theme="dark" className={`${sans.variable} ${mono.variable}`} suppressHydrationWarning>
      <head>
        <Script id="theme-boot" strategy="beforeInteractive" dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
      </head>
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
