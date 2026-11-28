"use client";

import { useEffect, useState } from "react";
import type { PaperTrading as Trading } from "@/hooks/usePaperTrading";
import { formatMoney, formatPct, formatPrice, formatQty, formatSignedMoney, formatTime, precisionFor } from "@/lib/format";
import { baseOf, CHARTS_ONLY_NOTE, isChartsOnly, isUnservedSymbol, pricePrecisionFor } from "@/lib/markets";
import { accountCurrencyFor, defaultBalanceFor, marketClosedReason, summarize, unrealized, type FillReason, type OrderType, type Side } from "@/lib/paper";
import { SegTabs, tabPanelProps } from "./shell/Tabs";

interface Props {
  symbol: string;
  trading: Trading;
  /** A price picked from the order book, applied once and then cleared with `onPickedUsed`. */
  picked: { symbol: string; price: number } | null;
  onPickedUsed: () => void;
  onSelectSymbol: (s: string) => void;
}

const SIZES = [10, 25, 50, 100];
const REASONS: Record<FillReason, string> = { market: "Market", limit: "Limit", stop: "Stop", sl: "Stop loss", tp: "Take profit", close: "Closed" };

/** Decimal places for an order quantity: about a cent of value per step. */
const qtyDigits = (price: number) => (price >= 10_000 ? 5 : price >= 100 ? 4 : price >= 1 ? 2 : 0);
/** A price as typed into the ticket: the market's tick decimals when known, else what suits its size. */
const priceText = (p: number, symbol?: string) => p.toFixed(symbol ? pricePrecisionFor(symbol, p) : precisionFor(p));
const num = (s: string) => (s.trim() === "" ? NaN : Number(s));

export default function PaperTrading({ symbol, trading, picked, onPickedUsed, onSelectSymbol }: Props) {
  const { account, prices } = trading;
  const last = prices[symbol];
  const base = baseOf(symbol);
  const sum = summarize(account, prices);
  // Session markets only: crypto never closes, so this stays null for every venue served today.
  const closedNote = marketClosedReason(symbol, Date.now());
  // A pair quoted in another currency (BTCUSDC, ETHBTC, BTCEUR) needs an account that settles in it.
  const chartCurrency = accountCurrencyFor(symbol);
  // Indian (charts-only) markets: no paper orders at all (licensed for the chart only).
  const chartsOnly = isChartsOnly(symbol);
  const otherCurrency = !chartsOnly && !isUnservedSymbol(symbol) && chartCurrency !== account.currency;


  const [side, setSide] = useState<Side>("buy");
  const [type, setType] = useState<OrderType>("market");
  const [qty, setQty] = useState("");
  const [price, setPrice] = useState("");
  const [slOn, setSlOn] = useState(false);
  const [tpOn, setTpOn] = useState(false);
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"positions" | "orders" | "history">("positions");

  useEffect(() => {
    setQty("");
    setPrice("");
    setSlOn(false);
    setTpOn(false);
    setError(null);
  }, [symbol]);

  useEffect(() => {
    if (!picked) return;
    if (picked.symbol === symbol) {
      setPrice(priceText(picked.price, symbol));
      setType((t) => (t === "market" ? "limit" : t));
    }
    onPickedUsed();
  }, [picked, symbol, onPickedUsed]);

  const ref = type === "market" ? last : num(price) || last;
  const qtyN = num(qty);
  const notional = Number.isFinite(qtyN) && ref ? qtyN * ref : null;

  /** Starting levels when a bracket is ticked: target 2% in profit, stop 1% in loss. */
  const bracketDefault = (which: "sl" | "tp") => {
    if (!ref) return "";
    const move = which === "tp" ? 0.02 : -0.01;
    return priceText(ref * (1 + (side === "buy" ? move : -move)), symbol);
  };

  const chooseType = (t: OrderType) => {
    setType(t);
    if (t !== "market" && !price && last) setPrice(priceText(last, symbol));
    setError(null);
  };

  const sizeTo = (pct: number) => {
    if (!ref) return;
    const d = qtyDigits(ref);
    const raw = ((sum.available * pct) / 100 / ref) * (1 - account.feePct / 100);
    setQty((Math.floor(raw * 10 ** d) / 10 ** d).toFixed(d));
    setError(null);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const err = trading.placeOrder({
      symbol,
      side,
      type,
      qty: qtyN,
      price: type === "market" ? undefined : num(price),
      sl: slOn ? num(sl) : undefined,
      tp: tpOn ? num(tp) : undefined,
    });
    setError(err);
    if (!err) {
      setSlOn(false);
      setTpOn(false);
    }
  };

  const positions = Object.values(account.positions);

  return (
    <section className="trading" aria-label="Paper trading">
      {chartsOnly ? (
        <div className="ticket" data-testid="paper-charts-only">
          <div className="ticket-head">
            <b>{symbol}</b>
          </div>
          <div className="ticket-note" role="note">
            {CHARTS_ONLY_NOTE}. Paper trading runs on the crypto markets; Indian charts are for viewing only.
          </div>
        </div>
      ) : (
      <form className="ticket" onSubmit={submit}>
        <div className="ticket-head">
          <b>{symbol}</b>
          <span className="muted">{last != null ? formatPrice(last) : "--"}</span>
        </div>
        <div className="seg sides" role="group" aria-label="Side">
          <button type="button" className={`buy ${side === "buy" ? "on" : ""}`} aria-pressed={side === "buy"} onClick={() => setSide("buy")}>
            Buy
          </button>
          <button type="button" className={`sell ${side === "sell" ? "on" : ""}`} aria-pressed={side === "sell"} onClick={() => setSide("sell")}>
            Sell
          </button>
        </div>
        <div className="seg" role="group" aria-label="Order type">
          {(["market", "limit", "stop"] as const).map((t) => (
            <button key={t} type="button" className={type === t ? "on" : ""} aria-pressed={type === t} onClick={() => chooseType(t)}>
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
        {type !== "market" && (
          <label className="field">
            <span>{type === "limit" ? "Limit price" : "Stop price"}</span>
            <input type="number" step="any" min="0" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} aria-label="Order price" />
          </label>
        )}
        <label className="field">
          <span>
            Quantity <em>{base}</em>
          </span>
          <input type="number" step="any" min="0" inputMode="decimal" value={qty} placeholder="0" onChange={(e) => setQty(e.target.value)} aria-label="Quantity" />
        </label>
        <div className="nudges sizes">
          {SIZES.map((p) => (
            <button key={p} type="button" className="nudge" disabled={!ref} onClick={() => sizeTo(p)} title={`${p}% of available margin`}>
              {p}%
            </button>
          ))}
        </div>
        <div className="ticket-note">{notional != null ? `≈ ${formatMoney(notional)} ${account.currency}` : `Available ${formatMoney(sum.available)} ${account.currency}`}</div>
        {closedNote && <div className="ticket-note">{closedNote}</div>}
        {otherCurrency && (
          <div className="ticket-note">
            This paper account settles in {account.currency}; {symbol} is priced in {chartCurrency}.{" "}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                const bal = defaultBalanceFor(chartCurrency);
                if (window.confirm(`Start a fresh ${formatMoney(bal)} ${chartCurrency} paper account? Positions, orders and history of the ${account.currency} account are cleared.`))
                  trading.reset(bal, chartCurrency);
              }}
            >
              Switch to a {chartCurrency} account
            </button>
          </div>
        )}

        <label className="check">
          <input
            type="checkbox"
            checked={tpOn}
            onChange={(e) => {
              setTpOn(e.target.checked);
              if (e.target.checked && !tp) setTp(bracketDefault("tp"));
            }}
          />
          <span>Take profit</span>
          <input type="number" step="any" min="0" disabled={!tpOn} value={tp} onChange={(e) => setTp(e.target.value)} aria-label="Take profit price" />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={slOn}
            onChange={(e) => {
              setSlOn(e.target.checked);
              if (e.target.checked && !sl) setSl(bracketDefault("sl"));
            }}
          />
          <span>Stop loss</span>
          <input type="number" step="any" min="0" disabled={!slOn} value={sl} onChange={(e) => setSl(e.target.value)} aria-label="Stop loss price" />
        </label>

        <button type="submit" className={`btn place ${side}`}>
          {side === "buy" ? "Buy" : "Sell"} {Number.isFinite(qtyN) && qtyN > 0 ? formatQty(qtyN) : ""} {base} {type === "market" ? "at market" : `${type} ${price || "--"}`}
        </button>
        {error && <div className="ticket-error" role="alert">{error}</div>}
        <p className="tester-desc">Simulated orders on live Binance prices: 1x margin, {account.feePct}% commission, no slippage on limits.</p>
      </form>
      )}

      <div className="tester-results">
        <div className="account">
          <Stat label="Balance" value={formatMoney(account.balance)} />
          <Stat label="Equity" value={formatMoney(sum.equity)} />
          <Stat label="Unrealized P&L" value={formatSignedMoney(sum.unrealized)} tone={sum.unrealized} />
          <Stat label="Realized P&L" value={formatSignedMoney(sum.realized)} tone={sum.realized} />
          <Stat label="Available" value={formatMoney(sum.available)} />
        </div>
        <div className="tester-head">
          <SegTabs
            scope="paper"
            label="Paper account"
            tabs={[
              ["positions", `Positions (${positions.length})`],
              ["orders", `Orders (${account.orders.length})`],
              ["history", `History (${account.fills.length})`],
            ]}
            selected={tab}
            onSelect={setTab}
          />
          <span className="tester-range" />
          <button
            className="btn"
            title="Start over with a fresh paper account"
            onClick={() => {
              const bal = defaultBalanceFor(account.currency);
              if (window.confirm(`Reset the paper account to ${formatMoney(bal)} ${account.currency}? Positions, orders and history are cleared.`)) trading.reset(bal);
            }}
          >
            Reset account
          </button>
        </div>

        <div className="trades" {...tabPanelProps("paper", tab)}>
          {tab === "positions" &&
            (positions.length === 0 ? (
              <div className="tester-msg">No open positions.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Side</th>
                    <th className="num-col">Qty</th>
                    <th className="num-col">Entry</th>
                    <th className="num-col">Last</th>
                    <th className="num-col">P&amp;L</th>
                    <th className="num-col">Take profit</th>
                    <th className="num-col">Stop loss</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {positions.map((p) => {
                    const px = prices[p.symbol];
                    const pnl = unrealized(p, px ?? p.avgPrice);
                    const pct = (pnl / (Math.abs(p.qty) * p.avgPrice)) * 100;
                    return (
                      <tr key={p.symbol}>
                        <td>
                          <button className="link-btn" onClick={() => onSelectSymbol(p.symbol)}>
                            {p.symbol}
                          </button>
                        </td>
                        <td className={p.qty > 0 ? "up" : "down"}>{p.qty > 0 ? "Long" : "Short"}</td>
                        <td className="num-col">{formatQty(Math.abs(p.qty))}</td>
                        <td className="num-col">{formatPrice(p.avgPrice)}</td>
                        <td className="num-col">{px != null ? formatPrice(px) : "--"}</td>
                        <td className={`num-col ${pnl >= 0 ? "up" : "down"}`}>
                          {formatSignedMoney(pnl)} <small>{formatPct(pct)}</small>
                        </td>
                        <td className="num-col">
                          <LevelInput value={p.tp} label={`${p.symbol} take profit`} onCommit={(v) => trading.setBracket(p.symbol, { tp: v })} />
                        </td>
                        <td className="num-col">
                          <LevelInput value={p.sl} label={`${p.symbol} stop loss`} onCommit={(v) => trading.setBracket(p.symbol, { sl: v })} />
                        </td>
                        <td className="num-col">
                          <button className="btn small" onClick={() => trading.closePosition(p.symbol)}>
                            Close
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ))}

          {tab === "orders" &&
            (account.orders.length === 0 ? (
              <div className="tester-msg">No working orders.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Side</th>
                    <th>Type</th>
                    <th className="num-col">Qty</th>
                    <th className="num-col">Price</th>
                    <th className="num-col">TP / SL</th>
                    <th>Placed</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {account.orders.map((o) => (
                    <tr key={o.id}>
                      <td>
                        <button className="link-btn" onClick={() => onSelectSymbol(o.symbol)}>
                          {o.symbol}
                        </button>
                      </td>
                      <td className={o.side === "buy" ? "up" : "down"}>{o.side === "buy" ? "Buy" : "Sell"}</td>
                      <td>{o.type === "limit" ? "Limit" : "Stop"}</td>
                      <td className="num-col">{formatQty(o.qty)}</td>
                      <td className="num-col">{formatPrice(o.price)}</td>
                      <td className="num-col">
                        {o.tp != null ? formatPrice(o.tp) : "--"} / {o.sl != null ? formatPrice(o.sl) : "--"}
                      </td>
                      <td>{formatTime(o.createdAt / 1000)}</td>
                      <td className="num-col">
                        <button className="btn small" onClick={() => trading.cancelOrder(o.id)}>
                          Cancel
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}

          {tab === "history" &&
            (account.fills.length === 0 ? (
              <div className="tester-msg">No trades yet.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Symbol</th>
                    <th>Side</th>
                    <th className="num-col">Qty</th>
                    <th className="num-col">Price</th>
                    <th className="num-col">Fee</th>
                    <th className="num-col">Realized P&amp;L</th>
                    <th>Type</th>
                  </tr>
                </thead>
                <tbody>
                  {account.fills.map((f) => (
                    <tr key={f.id}>
                      <td>{formatTime(f.time / 1000)}</td>
                      <td>{f.symbol}</td>
                      <td className={f.side === "buy" ? "up" : "down"}>{f.side === "buy" ? "Buy" : "Sell"}</td>
                      <td className="num-col">{formatQty(f.qty)}</td>
                      <td className="num-col">{formatPrice(f.price)}</td>
                      <td className="num-col">{formatMoney(f.fee)}</td>
                      <td className={`num-col ${f.pnl > 0 ? "up" : f.pnl < 0 ? "down" : ""}`}>{f.pnl !== 0 ? formatSignedMoney(f.pnl) : "--"}</td>
                      <td>{REASONS[f.reason]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
        </div>
        <p className="tester-note">
          Practice only: no real orders are sent. Prices update about once a second, and orders are checked only while this page is open. Drag stop-loss,
          take-profit and order lines on the chart to move them.
        </p>
      </div>
    </section>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: number }) {
  return (
    <div className="stat">
      <span>{label}</span>
      <b className={tone == null ? "" : tone > 0 ? "up" : tone < 0 ? "down" : ""}>{value}</b>
    </div>
  );
}

/** Inline price input for a position's stop-loss / take-profit; empty removes it. */
function LevelInput({ value, label, onCommit }: { value: number | undefined; label: string; onCommit: (v: number | null) => void }) {
  const [text, setText] = useState(value != null ? priceText(value) : "");
  useEffect(() => setText(value != null ? priceText(value) : ""), [value]);
  const commit = () => {
    const n = num(text);
    if (text.trim() === "") onCommit(null);
    else if (n > 0) onCommit(n);
    else setText(value != null ? priceText(value) : "");
  };
  return (
    <input
      className="level-input"
      type="number"
      step="any"
      min="0"
      placeholder="--"
      aria-label={label}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}
