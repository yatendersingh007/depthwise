import { SITE } from "./site";
import { symbolHeading, type SeoSymbol } from "./seoMarkets";

/**
 * Text for a symbol page, built from the registry's facts. Marketing's own text (SeoSymbol.blurb) replaces the
 * opening paragraphs when it exists. Plain factual sentences only: no tips, no price, no claim about what a
 * market will do. The page never shows a price, so it can never be stale.
 */

/** Page title without the brand ("Bitcoin BTC/USDT live chart"). */
export function symbolTitle(s: SeoSymbol): string {
  return s.market === "crypto-spot" ? `${s.name} ${s.code}/USDT live chart` : `${s.name} perpetual live chart`;
}

export function symbolDescription(s: SeoSymbol): string {
  return s.market === "crypto-spot"
    ? `Live ${s.name} (${s.code}/USDT) chart with indicators, drawing tools, order flow and a liquidity heatmap. Free to use without an account.`
    : `Live ${s.name} perpetual chart with indicators and drawing tools. Free to use without an account.`;
}

/** The "what it is" paragraphs under the h1. */
export function symbolIntro(s: SeoSymbol): readonly string[] {
  if (s.blurb && s.blurb.length > 0) return s.blurb;
  switch (s.market) {
    case "crypto-spot":
      return [
        `${s.name} (${s.code}) traded against the USDT stablecoin. Spot means the coin itself changes hands at the current price, around the clock and every day of the year, so the chart has no opening bell, no closing price and no weekend gap.`,
        `${SITE.name} draws it as candles from 1 minute to 1 month and adds indicators, drawing tools, order flow and a liquidity heatmap on the same chart.`,
      ];
    case "crypto-perpetuals":
      return [
        `A perpetual contract on ${s.name} (${s.code}) has no expiry date. A funding payment moves between long and short traders to keep its price close to the spot price, so funding and open interest show how crowded the trade is.`,
        `${SITE.name} draws it as candles from 1 minute to 1 month, with a derivatives panel (funding, open interest, the long and short ratio, liquidations), order flow and a liquidity heatmap.`,
      ];
    case "us-stock-perpetuals":
      return [
        `A perpetual contract that tracks the price of ${s.name}. It is a derivative, not the share itself: you cannot own the company through it, and its trading schedule and tick size are those of the contract.`,
        `${SITE.name} draws it as candles with the full set of indicators and drawing tools. Alerts and order flow are for the crypto markets.`,
      ];
    case "commodities":
      return [
        `A perpetual contract that tracks the price of ${s.name.toLowerCase().startsWith("wti") ? s.name : s.name.toLowerCase()}, with no expiry date. It is a derivative that follows the commodity price, not the physical metal or barrel.`,
        `${SITE.name} draws it as candles with the full set of indicators and drawing tools. Alerts and order flow are for the crypto markets.`,
      ];
  }
}

export interface Faq {
  q: string;
  a: string;
}

/** Questions answered on the page, and as FAQPage structured data (the two must match). */
export function symbolFaq(s: SeoSymbol): readonly Faq[] {
  const noun = s.market === "crypto-spot" ? `the ${s.name} pair` : `the ${s.name} perpetual`;
  return [
    {
      q: `Do I need an account to see the ${s.name} chart?`,
      a: `No. Charts, indicators and drawing tools work without an account. An account saves your layouts, drawings, watchlists and alerts and syncs them across devices.`,
    },
    {
      q: `Does this page show a live price?`,
      a: `No. It describes ${noun}. The full chart streams live data for this market and shows whether the feed is live or delayed.`,
    },
    {
      q: `Is this investment advice?`,
      a: `No. ${SITE.name} shows market data and tools for analysis. Nothing on it is a recommendation to buy or sell, and trading can lose money.`,
    },
  ];
}

export const heading = (s: SeoSymbol) => `${symbolHeading(s)} chart`;
