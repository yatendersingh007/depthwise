"use client";

import { Fragment, useEffect, useId, useRef, useState } from "react";
import { formatDateTime, formatPrice } from "@/lib/format";
import { baseOf, quoteOf } from "@/lib/markets";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { EDITOR_OVERLAY_ID, editorTitle, type EditorData } from "./AlertEditor";
import { alertStatus, CHANNEL_LABEL, describeCondition, expiryText, FIRE_LABEL, fireModeOf, STATUS_LABEL, type AlertStatus } from "./describe";
import { AlertIcon } from "./icons";
import { errorMessage, loadEvents, removeServerAlert, toggleServerAlert, useAlertEvents } from "./store";
import type { ServerAlert } from "./types";
import s from "./alerts.module.css";

/** Status pill classes: text carries the meaning, the tint only groups them (never price colors). */
const STATUS_CLASS: Record<AlertStatus, string> = {
  active: "badge badge-accent",
  paused: "badge",
  triggered: "badge badge-warn",
  expired: "badge",
};

/** Most recent firings listed in a card's timeline. */
const TIMELINE = 5;

export default function ServerAlertCard({ alert: a, onSelect }: { alert: ServerAlert; onSelect: (symbol: string) => void }) {
  const ws = useWorkspace();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [open, setOpen] = useState(false);
  const timelineId = useId();
  const deleteRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const expiry = expiryText(a.expiresAt);
  const status = alertStatus(a);

  const run = async (fn: () => Promise<unknown>, failTitle: string) => {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      ws.notify({ kind: "error", title: failTitle, body: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  // Move focus into the inline confirmation, and back to Delete when it is dismissed.
  const wasConfirming = useRef(false);
  useEffect(() => {
    if (confirming) cancelRef.current?.focus();
    else if (wasConfirming.current) deleteRef.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  return (
    <article className={`${s.card} ${status === "active" ? "" : s.cardOff}`} aria-label={a.name}>
      <div className={s.cardHead}>
        <button type="button" className={s.symbolBtn} onClick={() => onSelect(a.symbol)} title="Show on chart">
          {baseOf(a.symbol)}
          <small>/{quoteOf(a.symbol)}</small>
        </button>
        <span className="badge">{intervalLabel(a.interval)}</span>
        <span className={s.name} title={a.name}>
          {a.name}
        </span>
        <span className={STATUS_CLASS[status]}>{STATUS_LABEL[status]}</span>
        <span className={s.switch} title={a.active ? "Pause alert" : "Resume alert"}>
          <input
            type="checkbox"
            role="switch"
            checked={a.active}
            disabled={busy}
            aria-label={`${a.name}: ${a.active ? "on" : "off"}`}
            onChange={(e) => void run(() => toggleServerAlert(a.id, e.target.checked), "Couldn't change the alert")}
          />
          <span className={s.switchTrack} />
        </span>
      </div>

      <div className={s.chips}>
        {a.conditions.map((c, i) => (
          <Fragment key={i}>
            {i > 0 && <span className={s.chipAnd}>AND</span>}
            <span className={`${s.chip} num`}>{describeCondition(c)}</span>
          </Fragment>
        ))}
      </div>

      <div className={s.meta}>
        <span>Fires {FIRE_LABEL[fireModeOf(a)].toLowerCase()}</span>
        {a.channels.length > 0 && <span>{a.channels.map((c) => CHANNEL_LABEL[c]).join(", ")}</span>}
        {expiry && <span>{expiry}</span>}
        {a.lastTriggeredAt != null && (
          <span className={s.metaFired}>
            Fired {a.triggerCount}× · last {formatDateTime(a.lastTriggeredAt)}
          </span>
        )}
        <span className={s.actions}>
          {confirming ? (
            <span className={s.confirm} role="group" aria-label={`Delete ${a.name}?`}>
              <span>Delete?</span>
              <button
                type="button"
                className="btn small"
                disabled={busy}
                onClick={() => void run(() => removeServerAlert(a.id), "Couldn't delete the alert").then(() => setConfirming(false))}
              >
                Delete
              </button>
              <button
                ref={cancelRef}
                type="button"
                className="btn small"
                onClick={() => setConfirming(false)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setConfirming(false);
                  }
                }}
              >
                Keep
              </button>
            </span>
          ) : (
            <>
              {a.triggerCount > 0 && (
                <button
                  type="button"
                  className="icon-btn small ghost"
                  aria-expanded={open}
                  aria-controls={timelineId}
                  aria-label={`${open ? "Hide" : "Show"} firings of ${a.name}`}
                  title={open ? "Hide firings" : "Show firings"}
                  onClick={() => setOpen((v) => !v)}
                >
                  <AlertIcon name="history" />
                </button>
              )}
              <button
                type="button"
                className="icon-btn small ghost"
                aria-label={`Edit ${a.name}`}
                title="Edit"
                onClick={() => ws.openOverlay(EDITOR_OVERLAY_ID, { alert: a, overlayTitle: editorTitle(a, true) } satisfies EditorData)}
              >
                <AlertIcon name="edit" />
              </button>
              <button ref={deleteRef} type="button" className="icon-btn small ghost" aria-label={`Delete ${a.name}`} title="Delete" disabled={busy} onClick={() => setConfirming(true)}>
                <AlertIcon name="trash" />
              </button>
            </>
          )}
        </span>
      </div>

      {open && <Timeline id={timelineId} alertId={a.id} />}
    </article>
  );
}

/** This alert's recent firings, from the shared history cache. */
function Timeline({ id, alertId }: { id: string; alertId: string }) {
  const { phase, events } = useAlertEvents();
  useEffect(() => {
    if (phase === "idle") void loadEvents();
  }, [phase]);
  const mine = events.filter((e) => e.alertId === alertId).slice(0, TIMELINE);

  return (
    <div id={id} className={s.timeline}>
      {phase !== "ready" && mine.length === 0 ? (
        <span className="skeleton skeleton-text" style={{ width: 140 }} aria-label="Loading firings" />
      ) : mine.length === 0 ? (
        <p className={s.hint}>No firings in the recent history. Older ones are in History.</p>
      ) : (
        <ol className={s.timelineList} aria-label="Recent firings">
          {mine.map((e) => (
            <li key={e.id}>
              <time dateTime={new Date(e.firedAt).toISOString()}>{formatDateTime(e.firedAt)}</time>
              <span className="num">{formatPrice(e.price)}</span>
              <span className={s.timelineMsg}>{e.message}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
