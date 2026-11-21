import type { ExchangeAdapter } from "./types.js";

const TTL_MS = 10 * 60_000;
/** After a failed listing, symbols are let through (the hub's topic cap still applies) and the listing is retried this soon. */
const RETRY_MS = 30_000;

interface Listing {
  expires: number;
  symbols: Promise<Set<string> | null>;
}

const listings = new Map<ExchangeAdapter, Listing>();

/**
 * True when `symbol` is listed on the adapter's venue, so made-up symbols never become upstream
 * stream subscriptions. Fails open (true) while the venue's symbol list is unavailable.
 */
export async function isKnownSymbol(adapter: ExchangeAdapter, symbol: string, now = Date.now()): Promise<boolean> {
  let listing = listings.get(adapter);
  if (!listing || listing.expires <= now) {
    const next: Listing = { expires: now + TTL_MS, symbols: Promise.resolve(null) };
    next.symbols = adapter.symbols().then(
      (list) => new Set(list.map((s) => s.symbol)),
      () => {
        next.expires = Date.now() + RETRY_MS;
        return null;
      },
    );
    listings.set(adapter, (listing = next));
  }
  const symbols = await listing.symbols;
  return symbols === null || symbols.has(symbol);
}
