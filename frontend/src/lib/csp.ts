/**
 * The page Content-Security-Policy (used by next.config.ts), kept here as plain functions so a unit
 * test can check it. Third-party code is limited to the two payment checkouts (Razorpay, Paddle
 * Billing); nothing else outside our own origin and API may load. No third-party market widgets.
 */

/**
 * Exactly what the payment checkouts need (features/account-ui/checkout.ts). Their scripts load
 * only when the user starts a checkout, and card details are typed inside the providers' frames.
 * - Razorpay Checkout: checkout.js from checkout.razorpay.com; it opens its frame on
 *   api.razorpay.com and calls that API from the page.
 * - Paddle Billing: Paddle.js from cdn.paddle.com; the overlay checkout is a frame on
 *   buy.paddle.com (live) or sandbox-buy.paddle.com (sandbox).
 * Listed host by host: no wildcard origins.
 */
export const PAYMENT_ORIGINS = {
  script: ["https://checkout.razorpay.com", "https://cdn.paddle.com"],
  frame: ["https://api.razorpay.com", "https://buy.paddle.com", "https://sandbox-buy.paddle.com"],
  connect: ["https://api.razorpay.com"],
} as const;

export const originOf = (url: string) => new URL(url).origin;

export type Directives = Record<string, readonly string[]>;

export const policy = (directives: Directives) =>
  Object.entries(directives)
    .map(([name, sources]) => [name, ...sources].join(" "))
    .join("; ");

export interface PageCspOptions {
  isDev: boolean;
  apiUrl: string;
  wsUrl: string;
}

export function pageDirectives({ isDev, apiUrl, wsUrl }: PageCspOptions): Directives {
  return {
    "default-src": ["'self'"],
    // Next's App Router streams inline bootstrap scripts; React's dev tooling needs eval.
    "script-src": ["'self'", "'unsafe-inline'", ...(isDev ? ["'unsafe-eval'"] : []), ...PAYMENT_ORIGINS.script],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "blob:", "data:"],
    "font-src": ["'self'", "data:"],
    "connect-src": ["'self'", originOf(apiUrl), originOf(wsUrl), ...PAYMENT_ORIGINS.connect, ...(isDev ? ["ws:"] : [])],
    // Only the checkout frames.
    "frame-src": [...PAYMENT_ORIGINS.frame],
    "worker-src": ["'self'", "blob:"],
    "object-src": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'", originOf(apiUrl)],
    "frame-ancestors": ["'none'"],
  };
}

export const pagePolicy = (opts: PageCspOptions) => policy(pageDirectives(opts));

/**
 * A dedicated worker is governed by the CSP of its own script response, not the page's. The only
 * worker built from /_next/static is the strategy sandbox (lib/strategy/strategy.worker.ts): it may
 * load its own chunks and compile user scripts, but never reach the network, which also stops
 * `import("https://…")`, the one request API it cannot delete. Browsers ignore CSP on responses
 * loaded as ordinary <script> tags, so the rest of the bundle is unaffected.
 */
export const workerPolicy = () =>
  policy({
    "default-src": ["'none'"],
    "script-src": ["'self'", "'unsafe-eval'"],
    "connect-src": ["'none'"],
  });

/** Parses a policy string back into directives (for tests and diagnostics). */
export function parsePolicy(value: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of value.split(";")) {
    const [name, ...sources] = part.trim().split(/\s+/);
    if (name) out[name] = sources;
  }
  return out;
}
