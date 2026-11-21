"use client";

import { useEffect, useState } from "react";
import { formatPrice } from "@/lib/format";
import { baseOf, quoteOf } from "@/lib/markets";
import type { PriceAlert } from "@/lib/types";
import { activateOnKey } from "@/lib/a11y";
import { Icon } from "./shell/Icon";

interface Props {
  /** Symbol of the focused chart; new alerts are created for it. */
  symbol: string;
  /** Its latest price, or null while unknown. */
  price: number | null;
  alerts: PriceAlert[];
  permission: NotificationPermission | "unsupported";
  onAdd: (symbol: string, price: number, refPrice: number) => void;
  onRemove: (id: string) => void;
  onClearTriggered: () => void;
  onEnableNotifications: () => void;
  onSelect: (symbol: string) => void;
}

const NUDGES = [-5, -1, 1, 5];

export default function AlertsPanel(p: Props) {
  const [text, setText] = useState("");
  useEffect(() => setText(""), [p.symbol]);

  const level = Number(text);
  const valid = text.trim() !== "" && Number.isFinite(level) && level > 0 && p.price != null;
  const armed = p.alerts.filter((a) => !a.triggeredAt);
  const triggered = p.alerts.filter((a) => a.triggeredAt).sort((a, b) => b.triggeredAt! - a.triggeredAt!);

  const nudge = (pct: number) => {
    if (p.price == null) return;
    setText(String(+(p.price * (1 + pct / 100)).toPrecision(6)));
  };

  return (
    <div className="alerts">
      <form
        className="alert-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          p.onAdd(p.symbol, level, p.price!);
          setText("");
        }}
      >
        <div className="alert-form-head">
          New alert for <b>{p.symbol}</b>
          {p.price != null && <span className="muted">now {formatPrice(p.price)}</span>}
        </div>
        <div className="alert-form-row">
          <input
            className="input num alert-input"
            type="number"
            step="any"
            min="0"
            inputMode="decimal"
            placeholder={p.price != null ? formatPrice(p.price).replace(/,/g, "") : "Price"}
            value={text}
            onChange={(e) => setText(e.target.value)}
            aria-label="Alert price"
          />
          <button type="submit" className="btn primary" disabled={!valid}>
            Add
          </button>
        </div>
        <div className="nudges">
          {NUDGES.map((n) => (
            <button key={n} type="button" className="nudge" disabled={p.price == null} onClick={() => nudge(n)}>
              {n > 0 ? "+" : ""}
              {n}%
            </button>
          ))}
        </div>
        <p className="alert-tip">
          Or pick the bell tool (<kbd>Alt+A</kbd>) and click a price on the chart.
        </p>
      </form>

      <div className="alert-list">
        {p.alerts.length === 0 && <div className="empty-state">No alerts yet. Set a level above or use the bell tool on the chart.</div>}
        {armed.map((a) => (
          <AlertRow key={a.id} alert={a} onRemove={p.onRemove} onSelect={p.onSelect} />
        ))}
        {triggered.length > 0 && (
          <div className="alert-section">
            <span>Triggered</span>
            <button className="link-btn" onClick={p.onClearTriggered}>
              Clear
            </button>
          </div>
        )}
        {triggered.map((a) => (
          <AlertRow key={a.id} alert={a} onRemove={p.onRemove} onSelect={p.onSelect} />
        ))}
      </div>

      <div className="alert-foot">
        {p.permission === "default" && (
          <button className="link-btn" onClick={p.onEnableNotifications}>
            Turn on browser notifications
          </button>
        )}
        {p.permission === "granted" && <span>Browser notifications are on.</span>}
        {p.permission === "denied" && <span>Browser notifications are blocked for this site; you still get a sound and an on-screen alert.</span>}
        <span>Alerts are checked only while this page is open.</span>
      </div>
    </div>
  );
}

function AlertRow({ alert: a, onRemove, onSelect }: { alert: PriceAlert; onRemove: (id: string) => void; onSelect: (s: string) => void }) {
  const fired = a.triggeredAt != null;
  return (
    <div
      className={`alert-row ${fired ? "fired" : ""}`}
      role="button"
      tabIndex={0}
      onClick={() => onSelect(a.symbol)}
      onKeyDown={activateOnKey(() => onSelect(a.symbol))}
      title="Show on chart"
    >
      <span className="alert-icon" aria-hidden>
        {fired ? "✓" : a.direction === "above" ? "↑" : "↓"}
      </span>
      <span className="alert-main">
        <b>{baseOf(a.symbol)}</b>
        <small>/{quoteOf(a.symbol)}</small> {a.direction === "above" ? "rises to" : "falls to"} <b>{formatPrice(a.price)}</b>
        <span className="alert-sub">
          {fired
            ? `Triggered ${new Date(a.triggeredAt!).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}`
            : "Waiting"}
        </span>
      </span>
      <button
        className="wl-remove"
        title="Delete alert"
        aria-label="Delete alert"
        onClick={(e) => {
          e.stopPropagation();
          onRemove(a.id);
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
