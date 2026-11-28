"use client";

import { useEffect, useState, type FormEvent } from "react";
import { formatMoney, formatPrice } from "@/lib/format";
import type { Balance, Environment, OrderKind, Side, SymbolRules } from "./api";
import { ModeTag } from "./ModeBadge";
import { asDecimal, floorToStep, roundToTick } from "./rounding";
import { confirmAction, errorText, notifyExec, submitOrder } from "./store";

interface Props {
  symbol: string;
  last: number | undefined;
  rules: SymbolRules | null;
  balances: Balance[];
  mode: Environment;
}

const SIZES = [10, 25, 50, 100];
const KINDS: { id: OrderKind; label: string }[] = [
  { id: "market", label: "Market" },
  { id: "limit", label: "Limit" },
  { id: "stop_limit", label: "Stop-limit" },
];

const free = (balances: Balance[], asset: string) => Number(balances.find((b) => b.asset === asset)?.free ?? 0);
const trim = (s: string) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);

/** Order ticket for the connected exchange; mirrors the paper-trading ticket. */
export default function LiveTicket({ symbol, last, rules, balances, mode }: Props) {
  const [side, setSide] = useState<Side>("BUY");
  const [kind, setKind] = useState<OrderKind>("limit");
  const [qty, setQty] = useState("");
  const [price, setPrice] = useState("");
  const [stop, setStop] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setQty("");
    setPrice("");
    setStop("");
    setError(null);
  }, [symbol, mode]);

  const base = rules?.baseAsset ?? symbol.replace(/USDT$/, "");
  const quote = rules?.quoteAsset ?? "USDT";
  const tick = rules?.tickSize ?? "0";
  const step = (kind === "market" && Number(rules?.marketStepSize) > 0 ? rules?.marketStepSize : rules?.stepSize) ?? "0";
  const ref = kind === "market" ? last : Number(price) || last;
  const qtyN = Number(qty);
  const notional = qtyN > 0 && ref ? qtyN * ref : null;
  const available = side === "BUY" ? free(balances, quote) : free(balances, base);

  const chooseKind = (k: OrderKind) => {
    setKind(k);
    setError(null);
    if (k !== "market" && !price && last) setPrice(roundToTick(last, tick));
    if (k === "stop_limit" && !stop && last) setStop(roundToTick(last, tick));
  };

  const sizeTo = (pct: number) => {
    if (!ref) return;
    const raw = side === "BUY" ? (available * pct) / 100 / ref : (available * pct) / 100;
    setQty(floorToStep(raw, step));
    setError(null);
  };

  const verb = side === "BUY" ? "Buy" : "Sell";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const quantity = asDecimal(qty);
    const limit = kind === "market" ? undefined : asDecimal(price);
    const stopPrice = kind === "stop_limit" ? asDecimal(stop) : undefined;
    if (!quantity) return setError("Enter a quantity");
    if (kind !== "market" && !limit) return setError("Enter a limit price");
    if (kind === "stop_limit" && !stopPrice) return setError("Enter a stop price");

    const live = mode === "live";
    if (live) {
      const ok = await confirmAction({
        title: `${verb} ${quantity} ${base}`,
        rows: [
          ["Symbol", symbol],
          ["Type", KINDS.find((k) => k.id === kind)!.label],
          ...(stopPrice ? ([["Stop", stopPrice]] as [string, string][]) : []),
          ["Price", limit ?? "Market"],
          ["Est. value", notional != null ? `≈ ${formatMoney(notional)} ${quote}` : "--"],
        ],
        confirmLabel: `${verb} on mainnet`,
        live,
        tone: side === "BUY" ? "buy" : "sell",
      });
      if (!ok) return;
    }
    setBusy(true);
    try {
      const order = await submitOrder({ symbol, side, kind, quantity, price: limit ?? undefined, stopPrice: stopPrice ?? undefined });
      notifyExec("fill", `${order.status === "FILLED" ? "Filled" : "Order placed"}: ${verb} ${symbol}`, `${trim(order.origQty)} ${base}${kind === "market" ? "" : ` @ ${trim(order.price)}`}`);
      setQty("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="ticket" onSubmit={(e) => void submit(e)} aria-label="Live order ticket">
      <div className="ticket-head">
        <b>{symbol}</b>
        <span className="muted num">{last != null ? formatPrice(last) : "--"}</span>
      </div>
      <div className={`exec-banner ${mode}`}>
        <ModeTag mode={mode} />
        {mode === "live" ? "Real funds. Orders are confirmed before sending." : "Test funds on the Binance Spot Testnet."}
      </div>
      <div className="seg sides" role="group" aria-label="Side">
        <button type="button" className={`buy ${side === "BUY" ? "on" : ""}`} aria-pressed={side === "BUY"} onClick={() => setSide("BUY")}>
          Buy
        </button>
        <button type="button" className={`sell ${side === "SELL" ? "on" : ""}`} aria-pressed={side === "SELL"} onClick={() => setSide("SELL")}>
          Sell
        </button>
      </div>
      <div className="seg" role="group" aria-label="Order type">
        {KINDS.map((k) => (
          <button key={k.id} type="button" className={kind === k.id ? "on" : ""} aria-pressed={kind === k.id} onClick={() => chooseKind(k.id)}>
            {k.label}
          </button>
        ))}
      </div>
      {kind === "stop_limit" && (
        <label className="field">
          <span>Stop price</span>
          <input type="number" step="any" min="0" inputMode="decimal" value={stop} onChange={(e) => setStop(e.target.value)} onBlur={() => Number(stop) > 0 && setStop(roundToTick(Number(stop), tick))} aria-label="Stop price" />
        </label>
      )}
      {kind !== "market" && (
        <label className="field">
          <span>Limit price</span>
          <input type="number" step="any" min="0" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} onBlur={() => Number(price) > 0 && setPrice(roundToTick(Number(price), tick))} aria-label="Limit price" />
        </label>
      )}
      <label className="field">
        <span>
          Quantity <em>{base}</em>
        </span>
        <input type="number" step="any" min="0" inputMode="decimal" value={qty} placeholder="0" onChange={(e) => setQty(e.target.value)} onBlur={() => qtyN > 0 && setQty(floorToStep(qtyN, step))} aria-label="Quantity" />
      </label>
      <div className="nudges sizes">
        {SIZES.map((p) => (
          <button key={p} type="button" className="nudge" disabled={!ref || available <= 0} onClick={() => sizeTo(p)} title={`${p}% of available ${side === "BUY" ? quote : base}`}>
            {p}%
          </button>
        ))}
      </div>
      <div className="ticket-note">
        {notional != null ? `≈ ${formatMoney(notional)} ${quote} · ` : ""}Available {trim(available.toFixed(8))} {side === "BUY" ? quote : base}
      </div>
      {rules && (
        <div className="exec-hints" aria-label="Symbol trading rules">
          <span>Min {trim(rules.minQty)}</span>
          <span>Step {trim(step)}</span>
          <span>Tick {trim(tick)}</span>
          {Number(rules.minNotional) > 0 && (
            <span>
              Min value {trim(rules.minNotional)} {quote}
            </span>
          )}
        </div>
      )}
      <button type="submit" className={`btn place ${side === "BUY" ? "buy" : "sell"}`} disabled={busy}>
        {busy ? "Sending…" : `${verb} ${qtyN > 0 ? qty : ""} ${base} ${kind === "market" ? "at market" : `${kind === "limit" ? "limit" : "stop-limit"} ${price || "--"}`}`}
      </button>
      <div aria-live="polite">
        {error && (
          <div className="ticket-error" role="alert">
            {error}
          </div>
        )}
      </div>
    </form>
  );
}
