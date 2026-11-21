"use client";

import { Fragment, useState } from "react";
import { formatDateTime } from "@/lib/format";
import { baseOf, quoteOf } from "@/lib/markets";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { EDITOR_OVERLAY_ID, type EditorData } from "./AlertEditor";
import { CHANNEL_LABEL, describeCondition, expiryText, TRIGGER_LABEL } from "./describe";
import { AlertIcon } from "./icons";
import { errorMessage, removeServerAlert, toggleServerAlert } from "./store";
import type { ServerAlert } from "./types";
import s from "./alerts.module.css";

export default function ServerAlertCard({ alert: a, onSelect }: { alert: ServerAlert; onSelect: (symbol: string) => void }) {
  const ws = useWorkspace();
  const [busy, setBusy] = useState(false);
  const expiry = expiryText(a.expiresAt);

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

  return (
    <article className={`${s.card} ${a.active ? "" : s.cardOff}`} aria-label={a.name}>
      <div className={s.cardHead}>
        <button type="button" className={s.symbolBtn} onClick={() => onSelect(a.symbol)} title="Show on chart">
          {baseOf(a.symbol)}
          <small>/{quoteOf(a.symbol)}</small>
        </button>
        <span className="badge">{intervalLabel(a.interval)}</span>
        <span className={s.name} title={a.name}>
          {a.name}
        </span>
        <span className={s.switch} title={a.active ? "Pause alert" : "Resume alert"}>
          <input
            type="checkbox"
            role="switch"
            checked={a.active}
            disabled={busy}
            aria-label={`${a.name}: active`}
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
        <span>
          {TRIGGER_LABEL[a.triggerMode]} · {a.evaluateOn === "tick" ? "tick" : "bar close"}
        </span>
        {a.channels.length > 0 && <span>{a.channels.map((c) => CHANNEL_LABEL[c]).join(", ")}</span>}
        {expiry && <span>{expiry}</span>}
        {a.lastTriggeredAt != null && (
          <span className={s.metaFired}>
            Fired {a.triggerCount}× · last {formatDateTime(a.lastTriggeredAt)}
          </span>
        )}
        <span className={s.actions}>
          <button
            type="button"
            className="icon-btn small ghost"
            aria-label={`Edit ${a.name}`}
            title="Edit"
            onClick={() => ws.openOverlay(EDITOR_OVERLAY_ID, { alert: a } satisfies EditorData)}
          >
            <AlertIcon name="edit" />
          </button>
          <button
            type="button"
            className="icon-btn small ghost"
            aria-label={`Delete ${a.name}`}
            title="Delete"
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Delete the alert “${a.name}”? This can't be undone.`)) void run(() => removeServerAlert(a.id), "Couldn't delete the alert");
            }}
          >
            <AlertIcon name="trash" />
          </button>
        </span>
      </div>
    </article>
  );
}
