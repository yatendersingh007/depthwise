"use client";

import { useEffect, useId, useState } from "react";
import { ALERT_KEY, shortcutLabel } from "@/features/drawings/tools";
import { SHORTCUTS_OVERLAY_ID } from "@/features/drawings/shortcuts";
import { formatPrice } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";

const NUDGES = [-5, -1, 1, 5];

/**
 * One-line price alert. Signed in it creates a server alert (via useAlerts().add), signed out
 * a local one that is checked while the page is open.
 */
export default function QuickAdd({
  symbol,
  price,
  serverSide,
  onAdd,
}: {
  symbol: string;
  price: number | null;
  serverSide: boolean;
  onAdd: (symbol: string, level: number, refPrice: number) => void;
}) {
  const ws = useWorkspace();
  const inputId = useId();
  const [text, setText] = useState("");
  useEffect(() => setText(""), [symbol]);

  const level = Number(text);
  const valid = text.trim() !== "" && Number.isFinite(level) && level > 0 && price != null;

  return (
    <form
      className="alert-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onAdd(symbol, level, price!);
        setText("");
      }}
    >
      <label className="alert-form-head" htmlFor={inputId}>
        <span>
          Price alert for <b>{symbol}</b>
        </span>
        {price != null ? <span className="muted num">now {formatPrice(price)}</span> : <span className="skeleton skeleton-text" style={{ width: 72 }} />}
      </label>
      <div className="alert-form-row">
        <input
          id={inputId}
          className="input num alert-input"
          type="number"
          step="any"
          min="0"
          inputMode="decimal"
          placeholder={price != null ? formatPrice(price).replace(/,/g, "") : "Price"}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="btn primary" disabled={!valid}>
          Add
        </button>
      </div>
      <div className="nudges" role="group" aria-label="Set the level relative to the current price">
        {NUDGES.map((n) => (
          <button key={n} type="button" className="nudge" disabled={price == null} onClick={() => price != null && setText(String(+(price * (1 + n / 100)).toPrecision(6)))}>
            {n > 0 ? "+" : ""}
            {n}%
          </button>
        ))}
      </div>
      <p className="alert-tip">
        {serverSide ? "Runs on the server, even with this tab closed. " : "Checked while this page is open. "}
        On the chart, press <kbd>{shortcutLabel(ALERT_KEY)}</kbd> for the crosshair price or right-click a price.{" "}
        <button type="button" className="link-btn" onClick={() => ws.openOverlay(SHORTCUTS_OVERLAY_ID)}>
          All shortcuts
        </button>
      </p>
    </form>
  );
}
