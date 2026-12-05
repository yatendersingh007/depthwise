/**
 * Site-wide identity in one place. The product name is being changed, so every place that needs the
 * name, the address or the contact details reads it from here rather than spelling it out.
 */
const rawUrl = (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim().replace(/\/+$/, "");

export const SITE = {
  name: "Depthwise",
  /** What it is, finishing the sentence "Depthwise: ...". */
  tagline: "charts for crypto, India and US stock perpetuals",
  description: "Charts for crypto, Indian markets and US stock perpetuals, with order flow, a liquidity heatmap, Strategy Lab and an AI analyst.",
  /** Public address, no trailing slash (NEXT_PUBLIC_SITE_URL at build time; localhost while it is unset). */
  url: rawUrl || "http://localhost:3000",
  /** Shown on the legal pages; set NEXT_PUBLIC_CONTACT_EMAIL at build time. Empty until the owner decides. */
  contactEmail: process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "",
  /** The registered business name for the legal pages; set NEXT_PUBLIC_LEGAL_ENTITY at build time. */
  legalEntity: process.env.NEXT_PUBLIC_LEGAL_ENTITY ?? "",
  /** Search console ownership tokens (NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION, NEXT_PUBLIC_BING_SITE_VERIFICATION). */
  verification: {
    google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION || undefined,
    bing: process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION || undefined,
  },
} as const;

/** `Depthwise: charts for ...`, the home page title. */
export const SITE_TITLE = `${SITE.name}: ${SITE.tagline}`;

/** Whether NEXT_PUBLIC_SITE_URL is a real public address (not unset, not localhost). */
export const siteUrlConfigured = (url: string = rawUrl) => url !== "" && !/^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(url);

/** An absolute URL on this site for a path ("/markets" -> "https://example.com/markets"). */
export const absoluteUrl = (path: string) => `${SITE.url}${path === "/" ? "" : path}`;

/** The legal pages, in the order they are linked. */
export const LEGAL_LINKS = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/refund", label: "Refunds" },
  { href: "/pricing", label: "Pricing" },
  { href: "/risk-disclosure", label: "Risk" },
  { href: "/about", label: "About" },
  { href: "/contact", label: "Contact" },
] as const;

/** Same label as backend/src/legal.ts TERMS_VERSION: the draft a user accepts at sign-up. */
export const TERMS_VERSION = "draft-2026-12";
