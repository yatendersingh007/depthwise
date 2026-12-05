/**
 * The public, server-rendered pages: /markets, /markets/[market] and /symbol/[symbol]. This file is the
 * registry they are built from (and the sitemap lists): add an entry and the page, its metadata, its
 * structured data and its sitemap line exist. Every symbol was checked against the live listing.
 *
 * No exchange or broker names here: these strings go into titles, descriptions and share images.
 * `blurb` is where Marketing's own text for a symbol goes (150 to 300 words, no tips); without one the
 * page is built from the facts below.
 */

export type MarketSlug = "crypto-spot" | "crypto-perpetuals" | "us-stock-perpetuals" | "commodities" | "india";

export interface SeoMarket {
  slug: MarketSlug;
  /** Short name ("Crypto spot"), used in headings and breadcrumbs. */
  name: string;
  /** Page title, under 60 characters. */
  title: string;
  /** Under 155 characters. */
  description: string;
  /** Paragraphs under the h1. */
  intro: readonly string[];
  /** False keeps the page out of the sitemap and search results until it has enough of its own text. */
  indexable: boolean;
}

export const MARKETS: readonly SeoMarket[] = [
  {
    slug: "crypto-spot",
    name: "Crypto spot",
    title: "Crypto spot charts, USDT pairs",
    description: "Live candlestick charts for the largest crypto spot pairs, with indicators, drawings, order flow and a liquidity heatmap.",
    intro: [
      "Spot pairs trade the coin itself against the USDT stablecoin, around the clock and every day of the year. There is no opening bell and no closing price, so the chart never has a gap for the weekend.",
      "Each market below opens the full chart: candles from 1 minute to 1 month, indicators, drawing tools, order flow and a liquidity heatmap. Charts work without an account.",
    ],
    indexable: true,
  },
  {
    slug: "crypto-perpetuals",
    name: "Crypto perpetuals",
    title: "Crypto perpetual futures charts",
    description: "Charts for the largest crypto perpetual contracts, with funding, open interest, long and short ratios and liquidations beside the price.",
    intro: [
      "A perpetual contract has no expiry date. Its price stays close to the spot price through a funding payment that moves between long and short traders, so funding and open interest say a lot about how crowded a trade is.",
      "Each market below opens the full chart with a derivatives panel next to it: funding, open interest, the long and short ratio and liquidations, plus order flow and the liquidity heatmap.",
    ],
    indexable: true,
  },
  {
    slug: "us-stock-perpetuals",
    name: "US stock perpetuals",
    title: "US stock perpetual charts",
    description: "Charts for perpetual contracts that track US shares and funds such as NVIDIA, Tesla, Apple, SPY and QQQ, with the same tools as crypto.",
    intro: [
      "These are perpetual contracts that track the price of a US share or fund. They are derivatives, not the shares themselves: you cannot own the company through them, and they have their own trading schedule and tick size.",
      "Each market below opens the full chart, with indicators and drawing tools. Alerts and order flow are for the crypto markets.",
    ],
    indexable: true,
  },
  {
    slug: "commodities",
    name: "Commodities",
    title: "Gold, silver and oil perpetual charts",
    description: "Charts for gold, silver and crude oil perpetual contracts, with indicators and drawing tools.",
    intro: [
      "Perpetual contracts that track the price of gold, silver and crude oil, with no expiry date. They are derivatives that follow a commodity price, not the physical metal or barrel.",
      "Each market below opens the full chart, with indicators and drawing tools. Alerts and order flow are for the crypto markets.",
    ],
    indexable: true,
  },
  {
    slug: "india",
    name: "Indian markets",
    title: "Indian market charts: NSE, BSE and MCX",
    description: "Charts for Indian indices, shares, futures and MCX commodities, with indicators and drawings. Open the chart to browse every listing.",
    intro: [
      "Charts for Indian indices, shares, funds and futures on NSE and BSE, and MCX commodities, with the same indicators and drawing tools as the other markets. Indian charts are charts only: paper trading, server alerts and the AI analyst work on the crypto markets.",
      "The full listing is large and changes through the day, so it lives in the chart's market list rather than on a fixed page.",
    ],
    // Until there are symbol pages and its own text, a page with no list of markets would be thin.
    indexable: false,
  },
];

export interface SeoSymbol {
  /** URL part: /symbol/btcusdt */
  slug: string;
  /** The id the chart opens ("BTCUSDT", "BINANCE:BTCUSDT.P"). */
  id: string;
  /** Ticker as people say it ("BTC"). */
  code: string;
  /** Name for headings ("Bitcoin"). */
  name: string;
  market: Exclude<MarketSlug, "india">;
  /** Marketing's own text, when it exists. */
  blurb?: readonly string[];
}

const spot = (code: string, name: string): SeoSymbol => ({ slug: `${code.toLowerCase()}usdt`, id: `${code}USDT`, code, name, market: "crypto-spot" });
const perp = (code: string, name: string, market: SeoSymbol["market"] = "crypto-perpetuals"): SeoSymbol => ({
  slug: `${code.toLowerCase()}usdt-perp`,
  id: `BINANCE:${code}USDT.P`,
  code,
  name,
  market,
});

export const SEO_SYMBOLS: readonly SeoSymbol[] = [
  spot("BTC", "Bitcoin"),
  spot("ETH", "Ethereum"),
  spot("BNB", "BNB"),
  spot("SOL", "Solana"),
  spot("XRP", "XRP"),
  spot("DOGE", "Dogecoin"),
  spot("ADA", "Cardano"),
  spot("TRX", "TRON"),
  spot("AVAX", "Avalanche"),
  spot("LINK", "Chainlink"),
  spot("DOT", "Polkadot"),
  spot("SHIB", "Shiba Inu"),
  spot("LTC", "Litecoin"),
  spot("BCH", "Bitcoin Cash"),
  spot("NEAR", "NEAR Protocol"),
  spot("UNI", "Uniswap"),
  spot("APT", "Aptos"),
  spot("ARB", "Arbitrum"),
  spot("OP", "Optimism"),
  spot("PEPE", "Pepe"),
  perp("BTC", "Bitcoin"),
  perp("ETH", "Ethereum"),
  perp("SOL", "Solana"),
  perp("XRP", "XRP"),
  perp("DOGE", "Dogecoin"),
  perp("BNB", "BNB"),
  perp("NVDA", "NVIDIA", "us-stock-perpetuals"),
  perp("TSLA", "Tesla", "us-stock-perpetuals"),
  perp("AAPL", "Apple", "us-stock-perpetuals"),
  perp("AMZN", "Amazon", "us-stock-perpetuals"),
  perp("META", "Meta Platforms", "us-stock-perpetuals"),
  perp("GOOGL", "Alphabet", "us-stock-perpetuals"),
  perp("MSTR", "Strategy (MicroStrategy)", "us-stock-perpetuals"),
  perp("PLTR", "Palantir", "us-stock-perpetuals"),
  perp("SPY", "SPDR S&P 500 ETF", "us-stock-perpetuals"),
  perp("QQQ", "Invesco QQQ ETF", "us-stock-perpetuals"),
  perp("XAU", "Gold", "commodities"),
  perp("XAG", "Silver", "commodities"),
  perp("CL", "WTI crude oil", "commodities"),
];

export const marketBySlug = (slug: string) => MARKETS.find((m) => m.slug === slug);
export const symbolBySlug = (slug: string) => SEO_SYMBOLS.find((s) => s.slug === slug);
export const symbolsOf = (market: MarketSlug) => SEO_SYMBOLS.filter((s) => s.market === market);

/** Three other markets to link from a page: the same market first, then the rest, in registry order. */
export function relatedSymbols(s: SeoSymbol, count = 3): SeoSymbol[] {
  const others = SEO_SYMBOLS.filter((o) => o.slug !== s.slug);
  return [...others.filter((o) => o.market === s.market), ...others.filter((o) => o.market !== s.market)].slice(0, count);
}

/** How the chart opens this market (the app reads ?symbol=). */
export const chartLink = (id: string) => `/?symbol=${encodeURIComponent(id)}`;

/** "Bitcoin (BTCUSDT)" / "NVIDIA perpetual". The perpetuals say so; the spot pairs say the pair. */
export const symbolHeading = (s: SeoSymbol) => (s.market === "crypto-spot" ? `${s.name} (${s.code}/USDT)` : `${s.name} perpetual`);
