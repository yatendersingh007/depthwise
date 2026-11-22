"use client";

import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { formatPrice } from "@/lib/format";
import type { OverlayProps } from "@/lib/registry";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { EDITOR_OVERLAY_ID, editorTitle, type EditorData } from "./editorData";
import { newAlertInput } from "./describe";
import { alertLevel, directionFor, levelStep, levelText, type PriceAlertDraft } from "./level";
import { isGhostClick } from "./ghostClick";
import { useSession } from "./session";
import s from "./alerts.module.css";

type Direction = "above" | "below";

const VERB: Record<Direction, string> = { above: "Rises through", below: "Falls through" };

/**
 * The sheet a chart gesture opens (bell click, the alert shortcut, "Alert at <price>"): symbol,
 * interval and level are prefilled, nothing is saved until Create. Signed out, the alert is kept
 * in this browser with a notice; signed in, it runs on the server and "More options" hands the
 * draft to the full editor.
 */
export default function PriceAlertSheet({ data, close }: OverlayProps) {
  const ws = useWorkspace();
  const session = useSession();
  const signedIn = session.status === "authenticated";
  const draft = data as PriceAlertDraft | undefined;
  const ids = { level: useId(), hint: useId() };
  const [text, setText] = useState(() => (draft ? levelText(draft.symbol, draft.price) : ""));
  const [picked, setPicked] = useState<Direction | null>(null);
  const [saving, setSaving] = useState(false);
  const openedAt = useRef<number | null>(null);
  useEffect(() => {
    openedAt.current = performance.now();
  }, []);
  // Swallow the tap's own trailing click (keyboard presses report detail 0 and always go through).
  const dropGhostClick = (e: MouseEvent) => {
    if (e.detail > 0 && isGhostClick(openedAt.current, performance.now())) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  if (!draft) {
    return <div className="empty-state">No price was picked. Right-click a price on the chart, or use the bell tool.</div>;
  }

  const { symbol, interval, refPrice } = draft;
  const level = Number(text);
  const valid = text.trim() !== "" && Number.isFinite(level) && level > 0;
  const auto = valid ? directionFor(level, refPrice) : "above";
  const direction = picked ?? auto;
  const alreadyPast = valid && direction !== directionFor(level, refPrice) && level !== refPrice;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    // A typed level is snapped to the tick too, so it is a price the market can print.
    const final = alertLevel(symbol, level);
    // Unless the user picked a direction, useAlerts decides it from the live price (never a chart's candles).
    const where = await ws.alerts.add(symbol, final, refPrice, picked ? { interval, direction: picked } : { interval });
    ws.notify({
      kind: "fill",
      title: "Alert set",
      body: `${symbol} at ${formatPrice(final)}. ${where === "server" ? "It runs on the server, even with this tab closed." : "Checked while Depthwise is open in this browser."}`,
    });
    close();
  }

  const moreOptions = () => {
    const final = alertLevel(symbol, level);
    const input = newAlertInput(symbol, interval, final);
    input.conditions = [{ kind: "price", op: direction === "above" ? "crosses_above" : "crosses_below", value: final }];
    ws.openOverlay(EDITOR_OVERLAY_ID, { draft: input, price: refPrice, overlayTitle: editorTitle(input, false) } satisfies EditorData);
  };

  return (
    <form className={s.form} onSubmit={submit} onClickCapture={dropGhostClick} noValidate>
      <div className={s.sheetHead}>
        <span>
          <span className={s.sheetSymbol}>{symbol}</span> <span className="muted">· {intervalLabel(interval)}</span>
        </span>
        <span className="muted num">Last {formatPrice(refPrice)}</span>
      </div>

      <fieldset className={s.group}>
        <legend>When the price</legend>
        <div className="seg" role="group" aria-label="Direction">
          {(["above", "below"] as Direction[]).map((d) => (
            <button key={d} type="button" className={direction === d ? "on" : ""} aria-pressed={direction === d} onClick={() => setPicked(d)}>
              {VERB[d]}
            </button>
          ))}
        </div>
        <span className={s.stack}>
          <label className={s.label} htmlFor={ids.level}>
            Level
          </label>
          <div className={s.levelRow}>
            <input
              id={ids.level}
              className="input num"
              type="number"
              inputMode="decimal"
              min="0"
              step={levelStep(symbol, valid ? level : refPrice)}
              autoFocus
              value={text}
              aria-invalid={!valid}
              aria-describedby={ids.hint}
              onChange={(e) => setText(e.target.value)}
            />
          </div>
        </span>
        <p id={ids.hint} className={s.hint} aria-live="polite">
          {!valid
            ? "Enter a price above zero."
            : alreadyPast
              ? signedIn
                ? `The price is already ${direction === "above" ? "above" : "below"} this level, so it has to cross back first.`
                : "The price is already past this level, so this alert will fire straight away."
              : `Checked against ${symbol}'s live price; the level is rounded to the market's tick.`}
        </p>
      </fieldset>

      <p className={s.notice} role="note">
        {signedIn
          ? `Runs on the server for ${intervalLabel(interval)} and notifies you by browser push, even with this tab closed.`
          : "Local only: saved in this browser and checked while Depthwise is open. Sign in to get server delivery with the tab closed."}
      </p>

      <div className={s.footer}>
        <button
          type="button"
          className="btn"
          onClick={moreOptions}
          disabled={!valid}
          title={signedIn ? "Rules, channels, message and expiry" : "Ranges, several rules, message, expiry and sound"}
        >
          More options
        </button>
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!valid || saving}>
          {saving ? "Saving…" : "Set alert"}
        </button>
      </div>
    </form>
  );
}
