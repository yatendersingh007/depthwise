"use client";

import { useEffect, useId, useState } from "react";
import { ALERT_KEY, shortcutLabel } from "@/features/drawings/tools";
import { SHORTCUTS_OVERLAY_ID } from "@/features/drawings/shortcuts";
import { useReplay } from "@/features/layouts-replay/replay/store";
import { formatPrice } from "@/lib/format";
import { CHARTS_ONLY_NOTE, isChartsOnly } from "@/lib/markets";
import { useWorkspace } from "@/lib/workspace";
import { rewindBlocksAlerts } from "./describe";

const NUDGES = [-5, -1, 1, 5];

/** Id of the level input, so empty states can send focus here. */
export const QUICK_ADD_INPUT_ID = "alerts-quick-add-level";

/** Puts focus in the quick-add level field (from an empty state's "Set an alert"). */
export const focusQuickAdd = () => requestAnimationFrame(() => document.getElementById(QUICK_ADD_INPUT_ID)?.focus());

/**
 * One-line price alert. Signed in it creates a server alert (via useAlerts().add), signed out
 * a local one that is checked while the page is open. Off while Rewind is on: alerts are always
 * checked against live prices, so a level is never typed next to a replayed chart.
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
  const replay = useReplay();
  // Indian (charts-only) markets take no alerts; Rewind blocks new ones while it is on.
  const indian = isChartsOnly(symbol);
  const blocked = rewindBlocksAlerts(replay) || indian;
  const noteId = useId();
  const [text, setText] = useState("");
  useEffect(() => setText(""), [symbol]);

  const level = Number(text);
  const valid = !blocked && text.trim() !== "" && Number.isFinite(level) && level > 0 && price != null;

  return (
    <form
      className="alert-form"
      aria-describedby={blocked ? noteId : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        if (!valid) return;
        onAdd(symbol, level, price!);
        setText("");
      }}
    >
      <label className="alert-form-head" htmlFor={QUICK_ADD_INPUT_ID}>
        <span>
          Price alert for <b>{symbol}</b>
        </span>
        {price != null ? <span className="muted num">now {formatPrice(price)}</span> : <span className="skeleton skeleton-text" style={{ width: 72 }} />}
      </label>
      <div className="alert-form-row">
        <input
          id={QUICK_ADD_INPUT_ID}
          className="input num alert-input"
          type="number"
          step="any"
          min="0"
          inputMode="decimal"
          placeholder={price != null ? formatPrice(price).replace(/,/g, "") : "Price"}
          value={text}
          disabled={blocked}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="btn primary" disabled={!valid} title={indian ? CHARTS_ONLY_NOTE : undefined}>
          Add
        </button>
      </div>
      <div className="nudges" role="group" aria-label="Set the level relative to the current price">
        {NUDGES.map((n) => (
          <button
            key={n}
            type="button"
            className="nudge"
            disabled={price == null || blocked}
            onClick={() => price != null && setText(String(+(price * (1 + n / 100)).toPrecision(6)))}
          >
            {n > 0 ? "+" : ""}
            {n}%
          </button>
        ))}
      </div>
      {blocked ? (
        <p id={noteId} className="alert-tip" role="status">
          {indian
            ? `${CHARTS_ONLY_NOTE}: alerts watch crypto markets only.`
            : "New alerts are off while Rewind is on, because alerts are checked against live prices. Exit Rewind to add one; existing alerts keep running."}
        </p>
      ) : (
        <p className="alert-tip">
          {serverSide ? "Runs on the server, even with this tab closed. " : "Checked while this page is open. "}
          On the chart, press <kbd>{shortcutLabel(ALERT_KEY)}</kbd> for the crosshair price or right-click a price.{" "}
          <button type="button" className="link-btn" onClick={() => ws.openOverlay(SHORTCUTS_OVERLAY_ID)}>
            All shortcuts
          </button>
        </p>
      )}
    </form>
  );
}
