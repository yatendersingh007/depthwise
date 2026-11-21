import type { RequestHandler } from "express";

/**
 * Helmet-style response headers for a JSON API. The API never serves HTML, so the CSP
 * blocks everything; responses can't be framed, sniffed or leak a referrer.
 */
export function securityHeaders(opts: { hsts: boolean }): RequestHandler {
  const headers: [string, string][] = [
    ["Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"],
    ["Cross-Origin-Opener-Policy", "same-origin"],
    ["Cross-Origin-Resource-Policy", "same-site"],
    ["Origin-Agent-Cluster", "?1"],
    ["Referrer-Policy", "no-referrer"],
    ["X-Content-Type-Options", "nosniff"],
    ["X-DNS-Prefetch-Control", "off"],
    ["X-Frame-Options", "DENY"],
    ["X-Permitted-Cross-Domain-Policies", "none"],
  ];
  if (opts.hsts) headers.push(["Strict-Transport-Security", "max-age=31536000; includeSubDomains"]);
  return (_req, res, next) => {
    for (const [name, value] of headers) res.setHeader(name, value);
    next();
  };
}
