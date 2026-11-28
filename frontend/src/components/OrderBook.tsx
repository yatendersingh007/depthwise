"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchDepth, fetchTrades } from "@/lib/api";
import { compact, formatClock, formatQty } from "@/lib/format";
import type { BookLevel, MarketTrade } from "@/lib/types";
import { useDepthStream, useTradeStream } from "@/hooks/useMarketSocket";
import { baseOf, formatPriceFor, isChartsOnly, pricePrecisionFor, quoteOf, timezoneOf } from "@/lib/markets";
import { useInstrument } from "@/lib/useVenues";
import { accessOfError, INDIA_UNAVAILABLE } from "@/lib/indianData";
import { roveKeys, rovingStop } from "@/lib/a11y";
import { zoneLabel } from "@/lib/calendarFormat";

interface Props {
  symbol: string;
  /** Clicking a level or trade passes its price here (e.g. to the order ticket). */
  onPickPrice?: (price: number) => void;
}

const MAX_TRADES = 60;
/** Must match .ob-row's height in globals.css. */
const ROW_H = 19;

interface Row {
  price: number;
  qty: number;
  /** Cumulative quantity from the best price to this level. */
  cum: number;
}

function withTotals(levels: BookLevel[]): Row[] {
  let cum = 0;
  return levels.map(([price, qty]) => ({ price, qty, cum: (cum += qty) }));
}

export default function OrderBook({ symbol, onPickPrice }: Props) {
  // Indian (charts-only) markets have a book but no trade tape: the trades section is left out.
  const noTape = isChartsOnly(symbol);
  // Prices take the instrument's tick decimals, trade times its exchange's zone (the chart's axis zone); re-read when it loads.
  useInstrument(symbol);
  const zone = timezoneOf(symbol);
  const formatPrice = (n: number) => formatPriceFor(symbol, n);
  const [book, setBook] = useState<{ symbol: string; bids: BookLevel[]; asks: BookLevel[] } | null>(null);
  const [trades, setTrades] = useState<{ symbol: string; list: MarketTrade[] }>({ symbol, list: [] });
  const [error, setError] = useState<string | null>(null);
  const [bookKey, setBookKey] = useState<string | null>(null);
  const [tradeKey, setTradeKey] = useState<string | null>(null);
  // Levels per side that fit without a clipped row (both sides get the same height).
  const sideRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(10);
  useEffect(() => {
    const el = sideRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setFit(Math.max(1, Math.floor(el.clientHeight / ROW_H))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // REST snapshot so both lists fill at once, then the streams take over.
  useEffect(() => {
    const ctrl = new AbortController();
    setError(null);
    fetchDepth(symbol, 20, ctrl.signal)
      .then((d) => setBook((cur) => (cur?.symbol === symbol ? cur : { symbol, ...d })))
      .catch((e) => !ctrl.signal.aborted && setError(accessOfError(e) ? INDIA_UNAVAILABLE : String(e.message ?? e)));
    if (noTape) return () => ctrl.abort();
    fetchTrades(symbol, MAX_TRADES, ctrl.signal)
      .then((list) =>
        setTrades((cur) => {
          const seen = new Set(cur.symbol === symbol ? cur.list.map((t) => t.id) : []);
          const merged = cur.symbol === symbol ? [...cur.list, ...[...list].reverse().filter((t) => !seen.has(t.id))] : [...list].reverse();
          return { symbol, list: merged.sort((a, b) => b.id - a.id).slice(0, MAX_TRADES) };
        }),
      )
      .catch(() => {});
    return () => ctrl.abort();
  }, [symbol, noTape]);

  useDepthStream(symbol, (bids, asks) => setBook({ symbol, bids, asks }));
  useTradeStream(noTape ? "" : symbol, (batch) =>
    setTrades((cur) => ({ symbol, list: [...[...batch].reverse(), ...(cur.symbol === symbol ? cur.list : [])].slice(0, MAX_TRADES) })),
  );

  const current = book?.symbol === symbol ? book : null;
  const bids = useMemo(() => withTotals((current?.bids ?? []).slice(0, fit)), [current, fit]);
  const asks = useMemo(() => withTotals((current?.asks ?? []).slice(0, fit)), [current, fit]);
  const maxCum = Math.max(bids[bids.length - 1]?.cum ?? 0, asks[asks.length - 1]?.cum ?? 0, 1e-12);
  const tradeList = trades.symbol === symbol ? trades.list : [];
  const last = tradeList[0];
  const bestBid = bids[0]?.price;
  const bestAsk = asks[0]?.price;
  const spread = bestBid != null && bestAsk != null ? bestAsk - bestBid : null;
  const base = baseOf(symbol);
  const quote = quoteOf(symbol);

  // One tab stop for the whole book and one for the trades list; arrows move between rows.
  const askRows = [...asks].reverse();
  const bookStop = rovingStop([...askRows.map((r) => `ask${r.price}`), ...bids.map((r) => `bid${r.price}`)], bookKey);
  const tradeStop = rovingStop(tradeList.map((t) => `t${t.id}`), tradeKey);
  const bookKeys = roveKeys(".orderbook", "book", setBookKey);

  const level = (r: Row, side: "bid" | "ask") => {
    const key = `${side}${r.price}`;
    return (
      <button
        key={key}
        className={`ob-row ${side}`}
        data-rove="book"
        data-key={key}
        tabIndex={key === bookStop ? 0 : -1}
        onFocus={() => setBookKey(key)}
        onClick={() => onPickPrice?.(r.price)}
        title="Use this price in the order ticket"
        aria-label={`${side === "ask" ? "Ask" : "Bid"} ${formatPrice(r.price)}, ${formatQty(r.qty)} ${base}. Use in order ticket`}
        style={{ "--depth": `${(r.cum / maxCum) * 100}%` } as React.CSSProperties}
      >
        <span className="ob-price">{formatPrice(r.price)}</span>
        <span>{formatQty(r.qty)}</span>
        <span>{compact(r.price * r.qty)}</span>
      </button>
    );
  };

  return (
    <div className="orderbook">
      <div className="ob-head">
        <span>Price ({quote})</span>
        <span>Amount ({base})</span>
        <span>Total</span>
      </div>
      {error && !current && (
        <div className="empty-state">{error === INDIA_UNAVAILABLE ? INDIA_UNAVAILABLE : <>Couldn&apos;t load the order book: {error}</>}</div>
      )}
      {!error && !current && <div className="empty-state">Loading order book…</div>}
      <div className="ob-asks" ref={sideRef} role="group" aria-label="Asks. Arrow keys move through the book, Enter uses the price in the order ticket" onKeyDown={bookKeys}>
        {askRows.map((r) => level(r, "ask"))}
      </div>
      <div className="ob-mid">
        <b className={last ? (last.sell ? "down" : "up") : ""}>{last ? formatPrice(last.price) : "--"}</b>
        {spread != null && bestAsk != null && (
          <span className="muted">
            Spread {spread.toFixed(pricePrecisionFor(symbol, bestAsk))} ({((spread / bestAsk) * 100).toFixed(3)}%)
          </span>
        )}
      </div>
      <div className="ob-bids" role="group" aria-label="Bids" onKeyDown={bookKeys}>
        {bids.map((r) => level(r, "bid"))}
      </div>

      {!noTape && (
        <>
      <div className="ob-section">Recent trades</div>
      <div className="ob-head">
        <span>Price ({quote})</span>
        <span>Amount ({base})</span>
        <span title={`Trade times in ${zoneLabel(zone, Date.now())}, the chart's time zone`}>Time ({zoneLabel(zone, Date.now())})</span>
      </div>
      <div className="ob-trades" role="group" aria-label="Recent trades. Arrow keys move, Enter uses the price in the order ticket" onKeyDown={roveKeys(".ob-trades", "trades", setTradeKey)}>
        {tradeList.map((t) => (
          <button
            key={t.id}
            className="ob-row trade"
            data-rove="trades"
            data-key={`t${t.id}`}
            tabIndex={`t${t.id}` === tradeStop ? 0 : -1}
            onFocus={() => setTradeKey(`t${t.id}`)}
            onClick={() => onPickPrice?.(t.price)}
            title="Use this price in the order ticket"
            aria-label={`${t.sell ? "Sell" : "Buy"} ${formatPrice(t.price)}, ${formatQty(t.qty)} ${base} at ${formatClock(t.time, zone)} ${zoneLabel(zone, t.time)}. Use in order ticket`}
          >
            <span className={t.sell ? "down" : "up"}>{formatPrice(t.price)}</span>
            <span>{formatQty(t.qty)}</span>
            <span className="muted">{formatClock(t.time, zone)}</span>
          </button>
        ))}
        {tradeList.length === 0 && <div className="empty-state">Waiting for trades…</div>}
      </div>
        </>
      )}
    </div>
  );
}
