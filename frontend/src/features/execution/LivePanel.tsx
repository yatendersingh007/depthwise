"use client";

import { useEffect, useState } from "react";
import { SegTabs, tabPanelProps } from "@/components/shell/Tabs";
import { useTickerStream } from "@/hooks/useMarketSocket";
import { formatTime } from "@/lib/format";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { useOverlays } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { CHARTS_ONLY_NOTE, isBinanceSpot, isChartsOnly } from "@/lib/markets";
import { fetchHistory, type Balance, type ExecOrder } from "./api";
import LiveTicket from "./LiveTicket";
import { EXCHANGES_OVERLAY_ID } from "./ModeBadge";
import {
  cancel,
  cancelAll,
  confirmAction,
  currentMode,
  errorText,
  hasKeyFor,
  loadRules,
  moveOrder,
  notifyExec,
  refreshAccount,
  refreshStatus,
  useExec,
  type ExecState,
} from "./store";

type Tab = "orders" | "history" | "balances";

const trim = (s: string) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);
const TYPE_LABEL: Record<string, string> = { LIMIT: "Limit", MARKET: "Market", STOP_LOSS_LIMIT: "Stop-limit", TAKE_PROFIT_LIMIT: "Stop-limit", LIMIT_MAKER: "Limit maker" };
const typeLabel = (t: string) => TYPE_LABEL[t] ?? t;
const STREAM_LABEL = { connecting: "Connecting", live: "Live updates", polling: "Polling", idle: "Idle", offline: "Offline" } as const;

/** Dock tab "Live Trading": ticket, open orders, history and balances of the connected exchange. */
export default function LivePanel() {
  const s = useExec();
  const ws = useWorkspace();
  const overlays = useOverlays();
  const openExchanges = () => ws.openOverlay(EXCHANGES_OVERLAY_ID);

  // Indian (charts-only) markets: no live orders, whatever is connected.
  if (isChartsOnly(ws.symbol)) {
    return (
      <div className="exec-state">
        <div className="empty-state" role="note" data-testid="live-charts-only">
          <b>{CHARTS_ONLY_NOTE}</b>
          Live trading routes orders to a connected crypto exchange. Indian charts are for viewing only.
        </div>
      </div>
    );
  }

  // Live trading only ever talks to Binance spot: a perp or another venue's pair has no account here.
  if (!isBinanceSpot(ws.symbol)) {
    return (
      <div className="exec-state">
        <div className="empty-state" role="note" data-testid="live-spot-only">
          <b>Live trading works on Binance spot pairs only</b>
          Pick a Binance spot pair like BTCUSDT to trade from here.
        </div>
      </div>
    );
  }

  if (s.phase === "loading") {
    return (
      <div className="exec-skeleton" aria-busy="true" aria-label="Loading live trading">
        <span className="skeleton" />
        <span className="skeleton" />
      </div>
    );
  }
  if (s.phase === "signed-out") {
    const account = overlays.find((o) => o.id === ACCOUNT_OVERLAY.signIn);
    return (
      <div className="exec-state">
        <div className="empty-state">
          <b>Trade on Binance from the chart</b>
          Sign in to connect an exchange. Start on the Binance testnet with test funds.
          {account && (
            <button type="button" className="btn primary" onClick={() => ws.openOverlay(account.id)}>
              Sign in
            </button>
          )}
        </div>
      </div>
    );
  }
  if (s.phase === "error" || !s.status) {
    return (
      <div className="exec-state">
        <div className="empty-state" role="alert">
          <b>Live trading is unavailable</b>
          {s.error}
          <button type="button" className="btn" onClick={() => void refreshStatus()}>
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (!hasKeyFor(s, s.status.mode)) {
    return (
      <div className="exec-state">
        <div className="empty-state">
          <b>No exchange connected</b>
          {s.status.encryptionReady
            ? "Connect a Binance Spot Testnet API key to place real orders with test funds, right from the chart."
            : "This server can't store exchange keys yet (KEY_ENCRYPTION_SECRET is not set)."}
          <button type="button" className="btn primary" onClick={openExchanges}>
            Connect exchange
          </button>
        </div>
      </div>
    );
  }
  return <Connected s={s} symbol={ws.symbol} onSelectSymbol={ws.setSymbol} onOpenExchanges={openExchanges} />;
}

function Connected({ s, symbol, onSelectSymbol, onOpenExchanges }: { s: ExecState; symbol: string; onSelectSymbol: (s: string) => void; onOpenExchanges: () => void }) {
  const mode = currentMode(s);
  const [last, setLast] = useState<number>();
  const [tab, setTab] = useState<Tab>("orders");
  const [killing, setKilling] = useState(false);
  const rules = s.rules[symbol] ?? null;
  const orders = s.orders ?? [];

  useTickerStream([symbol], (t) => setLast(t.price));
  useEffect(() => {
    setLast(undefined);
    void loadRules(symbol);
  }, [symbol, mode]);

  const killSwitch = async () => {
    const ok = await confirmAction({
      title: "Cancel all open orders",
      rows: [
        ["Open orders", String(orders.length)],
        ["Account", mode === "live" ? "Binance mainnet" : "Binance testnet"],
      ],
      confirmLabel: "Cancel all orders",
      live: mode === "live",
      tone: "danger",
    });
    if (!ok) return;
    setKilling(true);
    try {
      const res = await cancelAll();
      if (res.failed.length) notifyExec("error", "Some orders were not cancelled", res.failed.map((f) => `${f.symbol}: ${f.error}`).join("; "));
      else notifyExec("alert", "All orders cancelled", `${res.cancelled.length} order${res.cancelled.length === 1 ? "" : "s"} cancelled`);
    } catch (err) {
      notifyExec("error", "Cancel all failed", errorText(err));
    } finally {
      setKilling(false);
    }
  };

  return (
    <section className="trading exec-panel" aria-label="Live trading">
      <LiveTicket symbol={symbol} last={last} rules={rules} balances={s.balances ?? []} mode={mode} />
      <div className="tester-results">
        <AccountStrip s={s} quote={rules?.quoteAsset ?? "USDT"} base={rules?.baseAsset ?? symbol.replace(/USDT$/, "")} />
        <div className="tester-head">
          <SegTabs
            scope="live"
            label="Live trading views"
            tabs={[
              ["orders", `Open orders (${orders.length})`],
              ["history", `History · ${symbol}`],
              ["balances", "Balances"],
            ]}
            selected={tab}
            onSelect={setTab}
          />
          <span className="tester-range">
            <span className={`exec-stream ${s.stream.state}`} title={s.stream.message}>
              <span className="exec-dot" aria-hidden />
              {STREAM_LABEL[s.stream.state]}
            </span>
          </span>
          <button type="button" className="btn small" onClick={onOpenExchanges}>
            Exchanges
          </button>
          <button type="button" className="btn small exec-kill" onClick={() => void killSwitch()} disabled={killing || orders.length === 0} title="Kill switch: cancel every open order on every symbol">
            {killing ? "Cancelling…" : "Cancel all"}
          </button>
        </div>
        {s.accountError && (
          <div className="exec-banner error" role="alert">
            {s.accountError}{" "}
            <button type="button" className="link-btn" onClick={() => void refreshAccount()}>
              Retry
            </button>
          </div>
        )}
        <div className="trades" {...tabPanelProps("live", tab)}>
          {tab === "orders" && <OpenOrders s={s} onSelectSymbol={onSelectSymbol} />}
          {tab === "history" && <History symbol={symbol} version={s.historyVersion} mode={mode} />}
          {tab === "balances" && <Balances balances={s.balances} />}
        </div>
        <p className="tester-note">Drag a working order&apos;s line on the chart (or edit its price here) to move it; its × cancels it.</p>
      </div>
    </section>
  );
}

function AccountStrip({ s, quote, base }: { s: ExecState; quote: string; base: string }) {
  const amount = (asset: string, field: "free" | "locked") => trim(s.balances?.find((b) => b.asset === asset)?.[field] ?? "0");
  const stat = (label: string, asset: string, field: "free" | "locked") => (
    <div className="stat">
      <span>{label}</span>
      {s.balances == null ? <span className="skeleton skeleton-text" style={{ width: 72 }} /> : <b>{amount(asset, field)}</b>}
    </div>
  );
  return (
    <div className="account">
      {stat(`${quote} free`, quote, "free")}
      {stat(`${quote} in orders`, quote, "locked")}
      {stat(`${base} free`, base, "free")}
      {stat(`${base} in orders`, base, "locked")}
    </div>
  );
}

function OpenOrders({ s, onSelectSymbol }: { s: ExecState; onSelectSymbol: (sym: string) => void }) {
  if (s.orders == null) return <TableSkeleton />;
  if (s.orders.length === 0) return <div className="empty-state">No open orders. Place a limit or stop-limit order from the ticket.</div>;
  const live = currentMode(s) === "live";

  const move = async (o: ExecOrder, field: "price" | "stopPrice", value: string) => {
    if (live) {
      const ok = await confirmAction({
        title: `Move ${o.side === "BUY" ? "buy" : "sell"} order`,
        rows: [
          ["Symbol", o.symbol],
          [field === "price" ? "Limit" : "Stop", `${trim(field === "price" ? o.price : o.stopPrice)} → ${value}`],
        ],
        confirmLabel: "Move order",
        live,
        tone: o.side === "BUY" ? "buy" : "sell",
      });
      if (!ok) return;
    }
    try {
      await moveOrder(o, { [field]: value });
    } catch (err) {
      notifyExec("error", "Could not move the order", errorText(err));
    }
  };

  return (
    <table>
      <thead>
        <tr>
          <th>Symbol</th>
          <th>Side</th>
          <th>Type</th>
          <th className="num-col">Filled / Qty</th>
          <th className="num-col">Stop</th>
          <th className="num-col">Price</th>
          <th>Placed</th>
          <th />
        </tr>
      </thead>
      <tbody>
        {s.orders.map((o) => {
          const busy = !!s.busy[o.clientOrderId];
          const stop = o.type === "STOP_LOSS_LIMIT" || o.type === "TAKE_PROFIT_LIMIT";
          return (
            <tr key={o.clientOrderId} className={busy ? "exec-row-busy" : ""} aria-busy={busy}>
              <td>
                <button className="link-btn" onClick={() => onSelectSymbol(o.symbol)}>
                  {o.symbol}
                </button>
              </td>
              <td className={o.side === "BUY" ? "up" : "down"}>{o.side === "BUY" ? "Buy" : "Sell"}</td>
              <td>{typeLabel(o.type)}</td>
              <td className="num-col">
                <span className="exec-filled">{trim(o.executedQty)}</span> / {trim(o.origQty)}
              </td>
              <td className="num-col">{stop ? <PriceInput value={trim(o.stopPrice)} label={`${o.symbol} stop price`} disabled={busy} onCommit={(v) => void move(o, "stopPrice", v)} /> : "--"}</td>
              <td className="num-col">
                <PriceInput value={trim(o.price)} label={`${o.symbol} limit price`} disabled={busy} onCommit={(v) => void move(o, "price", v)} />
              </td>
              <td>{formatTime(o.time / 1000)}</td>
              <td className="num-col">
                <button className="btn small" disabled={busy} onClick={() => cancel(o).catch((err) => notifyExec("error", "Cancel failed", errorText(err)))}>
                  Cancel
                </button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Inline price editor: Enter or blur commits a changed, positive value. */
function PriceInput({ value, label, disabled, onCommit }: { value: string; label: string; disabled: boolean; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const t = text.trim();
    if (t !== value && Number(t) > 0) onCommit(t);
    else setText(value);
  };
  return (
    <input
      className="level-input"
      type="number"
      step="any"
      min="0"
      aria-label={label}
      value={text}
      disabled={disabled}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") setText(value);
      }}
    />
  );
}

function History({ symbol, version, mode }: { symbol: string; version: number; mode: string }) {
  const [state, setState] = useState<{ key: string; orders?: ExecOrder[]; error?: string }>({ key: "" });
  const key = `${symbol}|${mode}|${version}`;

  useEffect(() => {
    let alive = true;
    fetchHistory(symbol).then(
      (orders) => alive && setState({ key, orders }),
      (err) => alive && setState({ key, error: errorText(err) }),
    );
    return () => {
      alive = false;
    };
  }, [symbol, key]);

  if (state.error && state.key === key) return <div className="tester-msg error" role="alert">{state.error}</div>;
  if (!state.orders) return <TableSkeleton />;
  if (state.orders.length === 0) return <div className="empty-state">No orders on {symbol} yet.</div>;
  return (
    <table>
      <thead>
        <tr>
          <th>Time</th>
          <th>Side</th>
          <th>Type</th>
          <th className="num-col">Filled / Qty</th>
          <th className="num-col">Avg price</th>
          <th className="num-col">Limit</th>
          <th>Status</th>
        </tr>
      </thead>
      <tbody>
        {state.orders.map((o) => {
          const filled = Number(o.executedQty);
          return (
            <tr key={o.clientOrderId}>
              <td>{formatTime(o.time / 1000)}</td>
              <td className={o.side === "BUY" ? "up" : "down"}>{o.side === "BUY" ? "Buy" : "Sell"}</td>
              <td>{typeLabel(o.type)}</td>
              <td className="num-col">
                {trim(o.executedQty)} / {trim(o.origQty)}
              </td>
              <td className="num-col">{filled > 0 ? trim((Number(o.cumQuote) / filled).toFixed(8)) : "--"}</td>
              <td className="num-col">{Number(o.price) > 0 ? trim(o.price) : "--"}</td>
              <td>{o.status.replace(/_/g, " ").toLowerCase()}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

function Balances({ balances }: { balances: Balance[] | null }) {
  if (balances == null) return <TableSkeleton />;
  if (balances.length === 0) return <div className="empty-state">This account has no balances. Testnet accounts are funded by Binance when the key is created.</div>;
  return (
    <table>
      <thead>
        <tr>
          <th>Asset</th>
          <th className="num-col">Free</th>
          <th className="num-col">In orders</th>
        </tr>
      </thead>
      <tbody>
        {[...balances]
          .sort((a, b) => a.asset.localeCompare(b.asset))
          .map((b) => (
            <tr key={b.asset}>
              <td>{b.asset}</td>
              <td className="num-col">{trim(b.free)}</td>
              <td className="num-col">{trim(b.locked)}</td>
            </tr>
          ))}
      </tbody>
    </table>
  );
}

function TableSkeleton() {
  return (
    <div className="exec-table-skeleton" aria-busy="true" aria-label="Loading">
      {[0, 1, 2].map((i) => (
        <span key={i} className="skeleton skeleton-text" />
      ))}
    </div>
  );
}
