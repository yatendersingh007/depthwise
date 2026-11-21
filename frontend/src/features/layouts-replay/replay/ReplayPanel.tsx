"use client";

import { useState, type FormEvent } from "react";
import { formatMoney, formatPct, formatPrice, formatQty, formatSignedMoney, formatTime, precisionFor } from "@/lib/format";
import { baseOf } from "@/lib/markets";
import { summarize, unrealized, type OrderType, type Side } from "@/lib/paper";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { FIcon } from "../icons";
import { Stat } from "../ui";
import { SUMMARY_OVERLAY, useExitReplay } from "./useExitReplay";
import {
  armReplay,
  cancelReplayOrder,
  clearResults,
  closeReplayPosition,
  placeReplayOrder,
  replayPrice,
  tradeBlocker,
  usePrefs,
  useReplay,
  type ReplaySession,
} from "./store";

const SIZES = [25, 50, 100];
const num = (s: string) => (s.trim() === "" ? NaN : Number(s));
const priceText = (p: number) => p.toFixed(precisionFor(p));
const qtyDigits = (price: number) => (price >= 10_000 ? 5 : price >= 100 ? 4 : price >= 1 ? 2 : 0);

/** Dock tab: the replay paper account (separate from live paper trading) and past replay results. */
export default function ReplayPanel() {
  const session = useReplay();
  if (!session || session.phase !== "active") return <Idle session={session} />;
  return <Trading session={session} />;
}

function Idle({ session }: { session: ReplaySession | null }) {
  const ws = useWorkspace();
  const prefs = usePrefs();
  const results = prefs?.results ?? [];

  return (
    <section className="lr-panel" aria-label="Bar replay">
      <div className="lr-panel-intro">
        {session?.phase === "selecting" && <div className="empty-state">Click a bar on the chart (or pick a date in the replay bar) to start.</div>}
        {session?.phase === "loading" && (
          <div className="lr-panel-skel" aria-busy="true">
            <span className="skeleton skeleton-text" style={{ width: 180 }} />
            <span className="skeleton skeleton-text" style={{ width: 120 }} />
          </div>
        )}
        {session?.phase === "error" && (
          <div className="empty-state lr-error" role="alert">
            {session.error}
          </div>
        )}
        {!session && (
          <div className="empty-state">
            <p>Replay history bar by bar and practise with a separate 10,000 USDT paper account. Indicators recompute on the replayed bars.</p>
            <button className="btn primary" onClick={() => ws.grid && armReplay(ws.grid.focus, ws.symbol, ws.interval)} disabled={!ws.grid}>
              <FIcon name="replay" size={16} /> Start bar replay on {ws.symbol}
            </button>
          </div>
        )}
      </div>
      <div className="lr-results">
        <div className="tester-head">
          <span className="lr-sec-title">Past replays</span>
          <span className="tester-range" />
          {results.length > 0 && (
            <button className="btn small" onClick={() => window.confirm("Clear all replay results?") && clearResults()}>
              Clear
            </button>
          )}
        </div>
        <div className="trades">
          {results.length === 0 ? (
            <div className="tester-msg">No finished replays yet. Results appear here when you exit a replay.</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Market</th>
                  <th>Period</th>
                  <th className="num-col">Bars</th>
                  <th className="num-col">Trades</th>
                  <th className="num-col">Win rate</th>
                  <th className="num-col">Return</th>
                  <th className="num-col">Buy &amp; hold</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {results.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {r.symbol} · {intervalLabel(r.interval)}
                    </td>
                    <td>
                      {formatTime(r.from)} → {formatTime(r.to)}
                    </td>
                    <td className="num-col">{r.stats.bars}</td>
                    <td className="num-col">{r.stats.trades}</td>
                    <td className="num-col">{Number.isFinite(r.stats.winRate) ? `${r.stats.winRate.toFixed(0)}%` : "—"}</td>
                    <td className={`num-col ${r.stats.returnPct >= 0 ? "up" : "down"}`}>{formatPct(r.stats.returnPct)}</td>
                    <td className="num-col">{formatPct(r.stats.buyHoldPct)}</td>
                    <td className="num-col">
                      <button className="btn small" onClick={() => ws.openOverlay(SUMMARY_OVERLAY, r)}>
                        Details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </section>
  );
}

function Trading({ session }: { session: ReplaySession }) {
  const exit = useExitReplay();
  const { account, symbol } = session;
  const last = replayPrice(session);
  const sum = summarize(account, last != null ? { [symbol]: last } : {});
  const blocked = tradeBlocker(session);
  const base = baseOf(symbol);
  const pos = account.positions[symbol];
  const orders = account.orders;

  const [side, setSide] = useState<Side>("buy");
  const [type, setType] = useState<OrderType>("market");
  const [qty, setQty] = useState("");
  const [price, setPrice] = useState("");
  const [sl, setSl] = useState("");
  const [tp, setTp] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"positions" | "orders" | "fills">("positions");

  const ref = type === "market" ? last : num(price) || last;
  const qtyN = num(qty);

  const sizeTo = (pct: number) => {
    if (!ref) return;
    const d = qtyDigits(ref);
    const raw = ((sum.available * pct) / 100 / ref) * (1 - account.feePct / 100);
    setQty((Math.floor(raw * 10 ** d) / 10 ** d).toFixed(d));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const err = placeReplayOrder({
      side,
      type,
      qty: qtyN,
      price: type === "market" ? undefined : num(price),
      sl: sl.trim() ? num(sl) : undefined,
      tp: tp.trim() ? num(tp) : undefined,
    });
    setError(err);
    if (!err) {
      setSl("");
      setTp("");
    }
  };

  return (
    <section className="trading" aria-label="Replay trading">
      <form className="ticket" onSubmit={submit}>
        <div className="ticket-head">
          <b>
            {symbol} <span className="badge badge-accent">Replay</span>
          </b>
          <span className="muted num">{last != null ? formatPrice(last) : "—"}</span>
        </div>
        <div className="seg sides" role="group" aria-label="Side">
          {(["buy", "sell"] as const).map((s) => (
            <button key={s} type="button" className={`${s} ${side === s ? "on" : ""}`} aria-pressed={side === s} onClick={() => setSide(s)}>
              {s === "buy" ? "Buy" : "Sell"}
            </button>
          ))}
        </div>
        <div className="seg" role="group" aria-label="Order type">
          {(["market", "limit", "stop"] as const).map((t) => (
            <button
              key={t}
              type="button"
              className={type === t ? "on" : ""}
              aria-pressed={type === t}
              onClick={() => {
                setType(t);
                if (t !== "market" && !price && last) setPrice(priceText(last));
              }}
            >
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
        </div>
        {type !== "market" && (
          <label className="field">
            <span>{type === "limit" ? "Limit price" : "Stop price"}</span>
            <input type="number" step="any" min="0" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
          </label>
        )}
        <label className="field">
          <span>
            Quantity <em>{base}</em>
          </span>
          <input type="number" step="any" min="0" inputMode="decimal" value={qty} placeholder="0" onChange={(e) => setQty(e.target.value)} />
        </label>
        <div className="nudges sizes">
          {SIZES.map((p) => (
            <button key={p} type="button" className="nudge" disabled={!ref} onClick={() => sizeTo(p)} title={`${p}% of available margin`}>
              {p}%
            </button>
          ))}
        </div>
        <label className="field">
          <span>
            Take profit <em>optional</em>
          </span>
          <input type="number" step="any" min="0" inputMode="decimal" value={tp} placeholder="—" onChange={(e) => setTp(e.target.value)} />
        </label>
        <label className="field">
          <span>
            Stop loss <em>optional</em>
          </span>
          <input type="number" step="any" min="0" inputMode="decimal" value={sl} placeholder="—" onChange={(e) => setSl(e.target.value)} />
        </label>
        <button type="submit" className={`btn place ${side}`} disabled={!!blocked}>
          {side === "buy" ? "Buy" : "Sell"} {Number.isFinite(qtyN) && qtyN > 0 ? formatQty(qtyN) : ""} {base} {type === "market" ? "at replay price" : type}
        </button>
        {(error || blocked) && (
          <div className="ticket-error" role="alert">
            {error ?? blocked}
          </div>
        )}
        <p className="tester-desc">
          Orders fill on replayed prices: market at the bar close, limits and stops as later bars move through them. {account.feePct}% commission.
        </p>
      </form>

      <div className="tester-results">
        <div className="account">
          <Stat label="Equity" value={formatMoney(sum.equity)} />
          <Stat label="Net P&L" value={formatSignedMoney(sum.equity - account.startBalance)} tone={sum.equity - account.startBalance} />
          <Stat label="Return" value={formatPct(((sum.equity - account.startBalance) / account.startBalance) * 100)} tone={sum.equity - account.startBalance} />
          <Stat label="Available" value={formatMoney(sum.available)} />
          <Stat label="Bars replayed" value={String(session.equity.length - 1)} />
        </div>
        <div className="tester-head">
          <div className="tester-tabs" role="tablist" aria-label="Replay account">
            {(
              [
                ["positions", `Position (${pos ? 1 : 0})`],
                ["orders", `Orders (${orders.length})`],
                ["fills", `Fills (${account.fills.length})`],
              ] as const
            ).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? "active" : ""} onClick={() => setTab(id)}>
                {label}
              </button>
            ))}
          </div>
          <span className="tester-range" />
          <button className="btn" onClick={() => exit()}>
            <FIcon name="stop" size={14} /> End replay &amp; see results
          </button>
        </div>
        <div className="trades" role="tabpanel">
          {tab === "positions" &&
            (!pos ? (
              <div className="tester-msg">No open position. Place an order on the left.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Side</th>
                    <th className="num-col">Qty</th>
                    <th className="num-col">Entry</th>
                    <th className="num-col">Price</th>
                    <th className="num-col">P&amp;L</th>
                    <th className="num-col">TP / SL</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className={pos.qty > 0 ? "up" : "down"}>{pos.qty > 0 ? "Long" : "Short"}</td>
                    <td className="num-col">{formatQty(Math.abs(pos.qty))}</td>
                    <td className="num-col">{formatPrice(pos.avgPrice)}</td>
                    <td className="num-col">{last != null ? formatPrice(last) : "—"}</td>
                    <td className={`num-col ${unrealized(pos, last ?? pos.avgPrice) >= 0 ? "up" : "down"}`}>{formatSignedMoney(unrealized(pos, last ?? pos.avgPrice))}</td>
                    <td className="num-col">
                      {pos.tp != null ? formatPrice(pos.tp) : "—"} / {pos.sl != null ? formatPrice(pos.sl) : "—"}
                    </td>
                    <td className="num-col">
                      <button className="btn small" disabled={!!blocked} onClick={() => setError(closeReplayPosition())}>
                        Close
                      </button>
                    </td>
                  </tr>
                </tbody>
              </table>
            ))}
          {tab === "orders" &&
            (orders.length === 0 ? (
              <div className="tester-msg">No working orders.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Side</th>
                    <th>Type</th>
                    <th className="num-col">Qty</th>
                    <th className="num-col">Price</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {orders.map((o) => (
                    <tr key={o.id}>
                      <td className={o.side === "buy" ? "up" : "down"}>{o.side === "buy" ? "Buy" : "Sell"}</td>
                      <td>{o.type}</td>
                      <td className="num-col">{formatQty(o.qty)}</td>
                      <td className="num-col">{formatPrice(o.price)}</td>
                      <td className="num-col">
                        <button className="btn small" onClick={() => cancelReplayOrder(o.id)}>
                          Cancel
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
          {tab === "fills" &&
            (account.fills.length === 0 ? (
              <div className="tester-msg">No fills yet.</div>
            ) : (
              <table>
                <thead>
                  <tr>
                    <th>Bar</th>
                    <th>Side</th>
                    <th className="num-col">Qty</th>
                    <th className="num-col">Price</th>
                    <th className="num-col">Fee</th>
                    <th className="num-col">Realized P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {account.fills.map((f) => (
                    <tr key={f.id}>
                      <td>{formatTime(f.time / 1000)}</td>
                      <td className={f.side === "buy" ? "up" : "down"}>{f.side === "buy" ? "Buy" : "Sell"}</td>
                      <td className="num-col">{formatQty(f.qty)}</td>
                      <td className="num-col">{formatPrice(f.price)}</td>
                      <td className="num-col">{formatMoney(f.fee)}</td>
                      <td className={`num-col ${f.pnl > 0 ? "up" : f.pnl < 0 ? "down" : ""}`}>{f.pnl !== 0 ? formatSignedMoney(f.pnl) : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ))}
        </div>
      </div>
    </section>
  );
}
