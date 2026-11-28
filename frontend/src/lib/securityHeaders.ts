/**
 * Static security headers sent with every page (wired in next.config.ts next to the page CSP).
 * Strict-Transport-Security is deliberately absent: the owner has not decided on HSTS yet.
 */
export const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
] as const;
