import { binanceSpot } from "./binance.js";
import { binanceFutures } from "./binanceFutures.js";
import { bybitPerp, bybitSpot } from "./bybit.js";
import { okxPerp, okxSpot } from "./okx.js";
import { refKey } from "./symbols.js";
import type { ExchangeAdapter, ExchangeId, MarketType } from "./types.js";

export const ADAPTERS: readonly ExchangeAdapter[] = [binanceSpot, binanceFutures, bybitSpot, bybitPerp, okxSpot, okxPerp];

const byKey = new Map(ADAPTERS.map((a) => [refKey(a.exchange, a.market), a]));

export function getAdapter(exchange: ExchangeId, market: MarketType): ExchangeAdapter {
  const a = byKey.get(refKey(exchange, market));
  if (!a) throw new Error(`No adapter for ${exchange} ${market}`);
  return a;
}
