import type { Metadata, Viewport } from "next";
import { JetBrains_Mono, Plus_Jakarta_Sans } from "next/font/google";
import Script from "next/script";
import { SITE, SITE_TITLE } from "@/lib/site";
import { THEME_BOOT_SCRIPT, THEME_COLORS } from "@/lib/themeBoot";
import "./globals.css";

const sans = Plus_Jakarta_Sans({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

export const metadata: Metadata = {
  // Absolute URLs for canonicals and share images. Set NEXT_PUBLIC_SITE_URL in production.
  metadataBase: new URL(SITE.url),
  title: SITE_TITLE,
  // No exchange names here: venues are credited beside their data, never used for marketing.
  description: SITE.description,
  applicationName: SITE.name,
  openGraph: { type: "website", siteName: SITE.name, title: SITE.name, description: SITE.description },
  twitter: { card: "summary_large_image", title: SITE.name, description: SITE.description },
  // Search console ownership tokens, when the owner has set them.
  verification: { google: SITE.verification.google, other: SITE.verification.bing ? { "msvalidate.01": SITE.verification.bing } : undefined },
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
        {children}
      </body>
    </html>
  );
}
