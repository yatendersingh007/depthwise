/**
 * Site-wide identity in one place. The product name is being changed, so every place that needs the
 * name or the contact details reads it from here rather than spelling it out.
 */
export const SITE = {
  name: "Depthwise",
  /** Shown on the legal pages; set NEXT_PUBLIC_CONTACT_EMAIL at build time. Empty until the owner decides. */
  contactEmail: process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "",
  /** The registered business name for the legal pages; set NEXT_PUBLIC_LEGAL_ENTITY at build time. */
  legalEntity: process.env.NEXT_PUBLIC_LEGAL_ENTITY ?? "",
} as const;

/** The legal pages, in the order they are linked. */
export const LEGAL_LINKS = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/refund", label: "Refunds" },
  { href: "/pricing", label: "Pricing" },
  { href: "/contact", label: "Contact" },
] as const;

/** Same label as backend/src/legal.ts TERMS_VERSION: the draft a user accepts at sign-up. */
export const TERMS_VERSION = "draft-2026-12";
