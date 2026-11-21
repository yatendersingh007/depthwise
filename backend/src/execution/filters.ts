import { formatDec, isDecimal, mulDec, parseDec, roundToStep } from "./decimal.js";

/** The trading rules of one symbol, from exchangeInfo. Decimal strings; "0" means "no limit". */
export interface SymbolRules {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  orderTypes: string[];
  tickSize: string;
  minPrice: string;
  maxPrice: string;
  stepSize: string;
  minQty: string;
  maxQty: string;
  marketStepSize: string;
  marketMinQty: string;
  marketMaxQty: string;
  minNotional: string;
  maxNotional: string;
  /** Whether the min / max notional also applies to market orders. */
  notionalMarketMin: boolean;
  notionalMarketMax: boolean;
}

interface RawFilter {
  filterType: string;
  [field: string]: unknown;
}

export interface RawSymbolInfo {
  symbol: string;
  status: string;
  baseAsset: string;
  quoteAsset: string;
  orderTypes: string[];
  filters: RawFilter[];
}

const str = (v: unknown) => (typeof v === "string" && isDecimal(v) ? v : "0");

export function parseRules(info: RawSymbolInfo): SymbolRules {
  const f = (type: string) => info.filters.find((x) => x.filterType === type);
  const price = f("PRICE_FILTER");
  const lot = f("LOT_SIZE");
  const market = f("MARKET_LOT_SIZE");
  const notional = f("NOTIONAL");
  const legacyMin = f("MIN_NOTIONAL");
  return {
    symbol: info.symbol,
    status: info.status,
    baseAsset: info.baseAsset,
    quoteAsset: info.quoteAsset,
    orderTypes: info.orderTypes,
    tickSize: str(price?.tickSize),
    minPrice: str(price?.minPrice),
    maxPrice: str(price?.maxPrice),
    stepSize: str(lot?.stepSize),
    minQty: str(lot?.minQty),
    maxQty: str(lot?.maxQty),
    marketStepSize: str(market?.stepSize),
    marketMinQty: str(market?.minQty),
    marketMaxQty: str(market?.maxQty),
    minNotional: str(notional?.minNotional ?? legacyMin?.minNotional),
    maxNotional: str(notional?.maxNotional),
    notionalMarketMin: notional ? notional.applyMinToMarket === true : legacyMin?.applyToMarket === true,
    notionalMarketMax: notional?.applyMaxToMarket === true,
  };
}

export type Side = "BUY" | "SELL";
export type OrderKind = "market" | "limit" | "stop_limit";

export interface OrderDraft {
  side: Side;
  kind: OrderKind;
  quantity: string;
  price?: string;
  stopPrice?: string;
}

export interface NormalizedOrder {
  /** Binance order type. */
  type: "MARKET" | "LIMIT" | "STOP_LOSS_LIMIT" | "TAKE_PROFIT_LIMIT";
  quantity: string;
  price?: string;
  stopPrice?: string;
  /** Estimated quote value (price × quantity). */
  notional: string;
}

export type FilterResult = { ok: true; order: NormalizedOrder } | { ok: false; field: "quantity" | "price" | "stopPrice" | "symbol"; error: string };

/**
 * A stop-limit triggers when the market crosses the stop toward it. Binance calls the
 * protective direction STOP_LOSS_LIMIT and the other TAKE_PROFIT_LIMIT, so pick by where the
 * stop sits relative to the current price (buy stop above / sell stop below = stop loss).
 */
export function stopLimitType(side: Side, stop: bigint, ref: bigint): "STOP_LOSS_LIMIT" | "TAKE_PROFIT_LIMIT" {
  const above = stop > ref;
  return (side === "BUY") === above ? "STOP_LOSS_LIMIT" : "TAKE_PROFIT_LIMIT";
}

/**
 * Rounds an order to the symbol's filters (quantity down to the step; price toward the side's
 * safer direction: buys down, sells up) and checks min/max quantity, price and notional, so
 * an order that would be rejected never reaches the exchange. `refPrice` is the last price,
 * used for market notional and to choose the stop-limit flavour.
 */
export function normalizeOrder(draft: OrderDraft, rules: SymbolRules, refPrice: string): FilterResult {
  if (rules.status !== "TRADING") return { ok: false, field: "symbol", error: `${rules.symbol} is not trading right now` };
  const fail = (field: "quantity" | "price" | "stopPrice", error: string): FilterResult => ({ ok: false, field, error });
  const D = parseDec;
  const isMarket = draft.kind === "market";

  if (!isDecimal(draft.quantity)) return fail("quantity", "Enter a quantity");
  const lotStep = isMarket && D(rules.marketStepSize) > 0n ? rules.marketStepSize : rules.stepSize;
  const minQty = isMarket && D(rules.marketMinQty) > 0n ? rules.marketMinQty : rules.minQty;
  const maxQty = isMarket && D(rules.marketMaxQty) > 0n ? rules.marketMaxQty : rules.maxQty;
  const qty = roundToStep(D(draft.quantity), D(lotStep), "floor");
  if (qty <= 0n || qty < D(minQty)) return fail("quantity", `Minimum quantity is ${formatDec(D(minQty))} ${rules.baseAsset}`);
  if (D(maxQty) > 0n && qty > D(maxQty)) return fail("quantity", `Maximum quantity is ${formatDec(D(maxQty))} ${rules.baseAsset}`);

  const roundPrice = (raw: string | undefined, field: "price" | "stopPrice"): bigint | FilterResult => {
    if (raw === undefined || !isDecimal(raw) || D(raw) <= 0n) return fail(field, field === "price" ? "Enter a limit price" : "Enter a stop price");
    const p = roundToStep(D(raw), D(rules.tickSize), draft.side === "BUY" ? "floor" : "ceil");
    if (p <= 0n) return fail(field, `Price is below the tick size ${formatDec(D(rules.tickSize))}`);
    if (D(rules.minPrice) > 0n && p < D(rules.minPrice)) return fail(field, `Minimum price is ${formatDec(D(rules.minPrice))}`);
    if (D(rules.maxPrice) > 0n && p > D(rules.maxPrice)) return fail(field, `Maximum price is ${formatDec(D(rules.maxPrice))}`);
    return p;
  };

  let type: NormalizedOrder["type"] = "MARKET";
  let price: bigint | undefined;
  let stop: bigint | undefined;
  if (!isMarket) {
    const p = roundPrice(draft.price, "price");
    if (typeof p !== "bigint") return p;
    price = p;
    type = "LIMIT";
  }
  if (draft.kind === "stop_limit") {
    const s = roundPrice(draft.stopPrice, "stopPrice");
    if (typeof s !== "bigint") return s;
    stop = s;
    if (!isDecimal(refPrice) || D(refPrice) <= 0n) return fail("stopPrice", "No current price to place a stop against");
    type = stopLimitType(draft.side, stop, D(refPrice));
  }
  if (!rules.orderTypes.includes(type)) return { ok: false, field: "symbol", error: `${rules.symbol} does not accept ${type} orders` };

  const valuePrice = price ?? (isDecimal(refPrice) ? D(refPrice) : 0n);
  const notional = mulDec(qty, valuePrice);
  const checkMin = !isMarket || rules.notionalMarketMin;
  const checkMax = !isMarket || rules.notionalMarketMax;
  if (checkMin && valuePrice > 0n && D(rules.minNotional) > 0n && notional < D(rules.minNotional)) {
    return fail("quantity", `Order value must be at least ${formatDec(D(rules.minNotional))} ${rules.quoteAsset}`);
  }
  if (checkMax && D(rules.maxNotional) > 0n && notional > D(rules.maxNotional)) {
    return fail("quantity", `Order value must be at most ${formatDec(D(rules.maxNotional))} ${rules.quoteAsset}`);
  }

  return {
    ok: true,
    order: {
      type,
      quantity: formatDec(qty),
      price: price === undefined ? undefined : formatDec(price),
      stopPrice: stop === undefined ? undefined : formatDec(stop),
      notional: formatDec(notional),
    },
  };
}
