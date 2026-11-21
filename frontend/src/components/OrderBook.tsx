"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchDepth, fetchTrades } from "@/lib/api";
import { compact, formatClock, formatPrice, formatQty, precisionFor } from "@/lib/format";
import type { BookLevel, MarketTrade } from "@/lib/types";
import { useDepthStream, useTradeStream } from "@/hooks/useMarketSocket";
import { baseOf, quoteOf } from "@/lib/markets";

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
  const [book, setBook] = useState<{ symbol: string; bids: BookLevel[]; asks: BookLevel[] } | null>(null);
  const [trades, setTrades] = useState<{ symbol: string; list: MarketTrade[] }>({ symbol, list: [] });
  const [error, setError] = useState<string | null>(null);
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
      .catch((e) => !ctrl.signal.aborted && setError(String(e.message ?? e)));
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
  }, [symbol]);

  useDepthStream(symbol, (bids, asks) => setBook({ symbol, bids, asks }));
  useTradeStream(symbol, (batch) =>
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

  const level = (r: Row, side: "bid" | "ask") => (
    <button
      key={`${side}${r.price}`}
      className={`ob-row ${side}`}
      onClick={() => onPickPrice?.(r.price)}
      title="Use this price in the order ticket"
      style={{ "--depth": `${(r.cum / maxCum) * 100}%` } as React.CSSProperties}
    >
      <span className="ob-price">{formatPrice(r.price)}</span>
      <span>{formatQty(r.qty)}</span>
      <span>{compact(r.price * r.qty)}</span>
    </button>
  );

  return (
    <div className="orderbook">
      <div className="ob-head">
        <span>Price ({quote})</span>
        <span>Amount ({base})</span>
        <span>Total</span>
      </div>
      {error && !current && <div className="empty-state">Couldn&apos;t load the order book: {error}</div>}
      {!error && !current && <div className="empty-state">Loading order book…</div>}
      <div className="ob-asks" ref={sideRef}>
        {[...asks].reverse().map((r) => level(r, "ask"))}
      </div>
      <div className="ob-mid">
        <b className={last ? (last.sell ? "down" : "up") : ""}>{last ? formatPrice(last.price) : "—"}</b>
        {spread != null && bestAsk != null && (
          <span className="muted">
            Spread {spread.toFixed(precisionFor(bestAsk))} ({((spread / bestAsk) * 100).toFixed(3)}%)
          </span>
        )}
      </div>
      <div className="ob-bids">{bids.map((r) => level(r, "bid"))}</div>

      <div className="ob-section">Recent trades</div>
      <div className="ob-head">
        <span>Price ({quote})</span>
        <span>Amount ({base})</span>
        <span>Time</span>
      </div>
      <div className="ob-trades">
        {tradeList.map((t) => (
          <button key={t.id} className="ob-row trade" onClick={() => onPickPrice?.(t.price)} title="Use this price in the order ticket">
            <span className={t.sell ? "down" : "up"}>{formatPrice(t.price)}</span>
            <span>{formatQty(t.qty)}</span>
            <span className="muted">{formatClock(t.time)}</span>
          </button>
        ))}
        {tradeList.length === 0 && <div className="empty-state">Waiting for trades…</div>}
      </div>
    </div>
  );
}
