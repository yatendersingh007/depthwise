"use client";

import { CHARTS_ONLY_NOTE, isChartsOnly } from "@/lib/markets";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useDepthStream, useTradeStream } from "@/hooks/useMarketSocket";
import { fetchDepth } from "@/lib/api";
import { compact, formatPrice, formatQty, precisionFor } from "@/lib/format";
import type { BookLevel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { errorText } from "./api";
import { bookImbalance, buildLadder, ladderSteps, pickAutoStep, rowKey, type LadderRow } from "./ladderModel";

/** Must match .of-ladder-row's height in orderflow.css. */
const ROW_H = 22;
const MAX_TRADED_PRICES = 4000;

const stepLabel = (s: number) => s.toFixed(Math.max(0, -Math.floor(Math.log10(s) + 1e-9)));

type Traded = Map<number, { bought: number; sold: number }>;

/**
 * Depth-of-market ladder: a fixed price ladder with resting bid/ask size and
 * the volume traded at each price since it opened. Click (or Enter on) a row
 * to load that price into the paper-trading ticket. Arrow keys move between
 * rows; PageUp/PageDown or the wheel scroll the ladder; C re-centres it.
 */
export default function DomLadder() {
  const ws = useWorkspace();
  // Indian (charts-only) markets: no trade tape, so no DOM (the order book tab still shows the book).
  if (isChartsOnly(ws.symbol)) {
    return (
      <div className="empty-state" role="note" data-testid="dom-charts-only">
        {CHARTS_ONLY_NOTE}. The DOM ladder needs a trade tape; the Order book tab shows the Indian book.
      </div>
    );
  }
  return <Ladder />;
}

function Ladder() {
  const ws = useWorkspace();
  const symbol = ws.symbol;
  const [book, setBook] = useState<{ symbol: string; bids: BookLevel[]; asks: BookLevel[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [traded, setTraded] = useState<{ symbol: string; map: Traded }>({ symbol, map: new Map() });
  const [last, setLast] = useState<{ symbol: string; price: number; sell: boolean } | null>(null);
  /** The grouping the user picked (a price step); null lets the ladder choose one from the book. */
  const [pickedStep, setPickedStep] = useState<number | null>(null);
  /** The grouping chosen automatically, kept while the book still fills the rows. */
  const [autoStep, setAutoStep] = useState<number | null>(null);
  /** Rows scrolled away from the mid price; null follows the market. */
  const [offset, setOffset] = useState<number | null>(null);
  const [focusPrice, setFocusPrice] = useState<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [rowsFit, setRowsFit] = useState(25);

  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setRowsFit(Math.max(5, Math.floor(el.clientHeight / ROW_H))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    setError(null);
    setOffset(null);
    setPickedStep(null);
    setAutoStep(null);
    fetchDepth(symbol, 20, ctrl.signal)
      .then((d) => setBook((cur) => (cur?.symbol === symbol ? cur : { symbol, ...d })))
      .catch((e) => !ctrl.signal.aborted && setError(errorText(e)));
    return () => ctrl.abort();
  }, [symbol]);

  useDepthStream(symbol, (bids, asks) => {
    setBook({ symbol, bids, asks });
    setError(null);
  });
  useTradeStream(symbol, (batch) => {
    if (batch.length === 0) return;
    setTraded((cur) => {
      const map: Traded = new Map(cur.symbol === symbol ? cur.map : []);
      for (const t of batch) {
        const v = map.get(t.price) ?? { bought: 0, sold: 0 };
        if (t.sell) v.sold += t.qty;
        else v.bought += t.qty;
        map.delete(t.price); // re-insert so the oldest prices are dropped first
        map.set(t.price, v);
      }
      while (map.size > MAX_TRADED_PRICES) map.delete(map.keys().next().value!);
      return { symbol, map };
    });
    const t = batch[batch.length - 1];
    setLast({ symbol, price: t.price, sell: t.sell });
  });

  const current = book?.symbol === symbol ? book : null;
  const bestBid = current?.bids[0]?.[0];
  const bestAsk = current?.asks[0]?.[0];
  const mid = bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : null;
  const decimals = mid != null ? precisionFor(mid) : 2;
  const steps = mid != null ? ladderSteps(mid, decimals) : [10 ** -decimals];
  const tradedMap = traded.symbol === symbol ? traded.map : null;
  // Automatic grouping is judged around the mid price, so scrolling never changes it.
  const auto = current && mid != null ? pickAutoStep(current.bids, current.asks, steps, mid, rowsFit, autoStep) : steps[0];
  const picked = pickedStep != null && steps.includes(pickedStep) ? pickedStep : null;
  const step = picked ?? auto;
  const center = mid != null ? mid + (offset ?? 0) * step : 0;
  useEffect(() => {
    if (current && auto !== autoStep) setAutoStep(auto);
  }, [current, auto, autoStep]);

  const rows = useMemo(
    () => (current && mid != null ? buildLadder(current.bids, current.asks, step, center, rowsFit, tradedMap ?? new Map()) : []),
    [current, mid, step, center, rowsFit, tradedMap],
  );
  const maxSize = rows.reduce((m, r) => Math.max(m, r.bid, r.ask), 0) || 1;
  const maxTraded = rows.reduce((m, r) => Math.max(m, r.bought + r.sold), 0) || 1;
  const imbalance = current ? bookImbalance(current.bids, current.asks) : 0.5;
  const lastTrade = last?.symbol === symbol ? last : null;
  const lastKey = lastTrade ? rowKey(lastTrade.price, step, "bid") : null;
  const bidKey = bestBid != null ? rowKey(bestBid, step, "bid") : null;
  const askKey = bestAsk != null ? rowKey(bestAsk, step, "ask") : null;
  const tabStop = rows.find((r) => r.price === focusPrice)?.price ?? rows.find((r) => r.bid > 0)?.price ?? rows[0]?.price;

  const scroll = (n: number) => setOffset((o) => (o ?? 0) + n);
  const focusRow = (index: number) => {
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>("button.of-ladder-row");
    const b = buttons?.[Math.max(0, Math.min(index, (buttons?.length ?? 1) - 1))];
    b?.focus();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>("button.of-ladder-row") ?? [])];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const page = Math.max(1, Math.floor(rowsFit / 2));
    const keys: Record<string, () => void> = {
      ArrowUp: () => (i <= 0 ? scroll(1) : focusRow(i - 1)),
      ArrowDown: () => (i >= buttons.length - 1 ? scroll(-1) : focusRow(i + 1)),
      PageUp: () => scroll(page),
      PageDown: () => scroll(-page),
      Home: () => focusRow(0),
      End: () => focusRow(buttons.length - 1),
      c: () => setOffset(null),
    };
    const fn = keys[e.key];
    if (!fn) return;
    e.preventDefault();
    fn();
  };

  const rowClass = (r: LadderRow, k: number) => {
    const side = askKey != null && k >= askKey ? "ask" : bidKey != null && k <= bidKey ? "bid" : "spread";
    return `of-ladder-row ${side}${k === lastKey ? " last" : ""}${k === bidKey || k === askKey ? " best" : ""}`;
  };

  return (
    <div className="of-dom">
      <div className="of-dom-head">
        <div className="of-dom-meta">
          <b>{symbol}</b>
          {bestBid != null && bestAsk != null ? (
            <span className="muted num">
              Spread {(bestAsk - bestBid).toFixed(decimals)} · {(((bestAsk - bestBid) / bestAsk) * 100).toFixed(3)}%
            </span>
          ) : (
            <span className="skeleton skeleton-text" style={{ width: 120 }} />
          )}
        </div>
        <div className="of-dom-tools">
          <label className="field of-dom-step">
            <span className="sr-only">Price grouping</span>
            <select
              value={picked ?? "auto"}
              onChange={(e) => setPickedStep(e.target.value === "auto" ? null : Number(e.target.value))}
              aria-label="Price grouping"
            >
              <option value="auto">Auto {stepLabel(auto)}</option>
              {steps.map((s) => (
                <option key={s} value={s}>
                  {stepLabel(s)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn small" onClick={() => setOffset(null)} disabled={offset == null} title="Re-centre on the market (C)">
            Centre
          </button>
          <button type="button" className="btn small" onClick={() => setTraded({ symbol, map: new Map() })} title="Reset the traded-volume column">
            Reset
          </button>
        </div>
      </div>

      <div className="of-imbalance" title={`Top 20 levels: ${(imbalance * 100).toFixed(0)}% bids`}>
        <span className="of-imbalance-bid" style={{ width: `${imbalance * 100}%` }} />
        <span className="of-imbalance-labels num">
          <span className="up">Bids {(imbalance * 100).toFixed(0)}%</span>
          <span className="down">{((1 - imbalance) * 100).toFixed(0)}% Asks</span>
        </span>
      </div>

      <div className="of-ladder-cols" aria-hidden>
        <span>Bid</span>
        <span>Price</span>
        <span>Ask</span>
        <span>Traded</span>
      </div>

      <div
        className="of-ladder"
        ref={listRef}
        role="group"
        aria-label={`${symbol} price ladder. Arrow keys move, Page Up and Page Down scroll, C re-centres, Enter loads the price into the order ticket.`}
        onKeyDown={onKeyDown}
        onWheel={(e) => rows.length && scroll(e.deltaY > 0 ? -2 : 2)}
      >
        {error && !current && (
          <div className="empty-state">
            Couldn&apos;t load the order book: {error}. It will appear as soon as the live feed connects.
          </div>
        )}
        {!error &&
          !current &&
          Array.from({ length: 12 }, (_, i) => (
            <div key={i} className="of-ladder-skeleton">
              <span className="skeleton skeleton-text" />
              <span className="skeleton skeleton-text" />
              <span className="skeleton skeleton-text" />
            </div>
          ))}
        {current && rows.length === 0 && <div className="empty-state">The order book is empty for {symbol}.</div>}
        {rows.map((r) => {
          const k = Math.round(r.price / step);
          const tradedVol = r.bought + r.sold;
          return (
            <button
              key={r.price}
              type="button"
              className={rowClass(r, k)}
              tabIndex={r.price === tabStop ? 0 : -1}
              onFocus={() => setFocusPrice(r.price)}
              onClick={() => ws.pickPrice(r.price)}
              aria-label={`${formatPrice(r.price)}: bid ${formatQty(r.bid)}, ask ${formatQty(r.ask)}, traded ${formatQty(tradedVol)}. Load into the order ticket.`}
            >
              <span className="of-cell bid" style={{ "--size": `${(r.bid / maxSize) * 100}%` } as React.CSSProperties}>
                {r.bid > 0 ? formatQty(r.bid) : ""}
              </span>
              <span className="of-cell price">{formatPrice(r.price)}</span>
              <span className="of-cell ask" style={{ "--size": `${(r.ask / maxSize) * 100}%` } as React.CSSProperties}>
                {r.ask > 0 ? formatQty(r.ask) : ""}
              </span>
              <span
                className="of-cell traded"
                style={{ "--buy": `${(r.bought / maxTraded) * 100}%`, "--sell": `${(r.sold / maxTraded) * 100}%` } as React.CSSProperties}
              >
                {tradedVol > 0 ? compact(tradedVol) : ""}
              </span>
            </button>
          );
        })}
      </div>
      <p className="of-dom-foot">Click a price to load it into the order ticket.</p>
    </div>
  );
}
