"use client";

import { formatPrice } from "@/lib/format";
import { baseOf, quoteOf } from "@/lib/markets";
import { activateOnKey } from "@/lib/a11y";
import type { PriceAlert } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { Icon } from "@/components/shell/Icon";
import { EDITOR_OVERLAY_ID, type EditorData } from "./AlertEditor";
import { newAlertInput } from "./describe";
import { AlertIcon } from "./icons";
import QuickAdd from "./QuickAdd";
import ServerAlertCard from "./ServerAlertCard";
import { loadAlerts, useServerAlerts } from "./store";
import type { ManagerProps } from "./AlertManager";
import s from "./alerts.module.css";

export default function AlertsView({ p, signedIn }: { p: ManagerProps; signedIn: boolean }) {
  const ws = useWorkspace();
  const server = useServerAlerts();
  const local = p.alerts.filter((a) => !a.id.startsWith("srv:"));
  const armed = local.filter((a) => !a.triggeredAt);
  const triggered = local.filter((a) => a.triggeredAt).sort((a, b) => b.triggeredAt! - a.triggeredAt!);
  const usage = server.usage;
  const full = usage != null && usage.active >= usage.limit;

  const openEditor = () =>
    ws.openOverlay(EDITOR_OVERLAY_ID, { draft: newAlertInput(p.symbol, ws.interval, p.price), price: p.price } satisfies EditorData);

  return (
    <div className={s.view}>
      <QuickAdd symbol={p.symbol} price={p.price} serverSide={signedIn} onAdd={p.onAdd} />

      {signedIn ? (
        <>
          <div className={s.toolbar}>
            {usage ? (
              <div className={s.usage}>
                <div className={s.usageRow}>
                  <span>Server alerts</span>
                  <span className="num">
                    {usage.active} / {usage.limit} active
                  </span>
                </div>
                <div className={s.meter} role="meter" aria-label="Active server alerts" aria-valuenow={usage.active} aria-valuemin={0} aria-valuemax={usage.limit}>
                  <div className={`${s.meterFill} ${full ? s.meterFull : ""}`} style={{ transform: `scaleX(${Math.min(1, usage.active / Math.max(usage.limit, 1))})` }} />
                </div>
              </div>
            ) : (
              <span className="skeleton skeleton-text" style={{ width: 120 }} />
            )}
            <button type="button" className="btn small primary" onClick={openEditor} disabled={full} title={full ? "Your plan's limit is reached: pause or delete an alert" : undefined}>
              <AlertIcon name="plus" size={14} /> New alert
            </button>
          </div>

          {(server.phase === "loading" || server.phase === "idle") && server.alerts.length === 0 && (
            <div className={s.stack} aria-busy="true" aria-label="Loading alerts">
              {[0, 1, 2].map((i) => (
                <div key={i} className={`skeleton ${s.skeletonCard}`} />
              ))}
            </div>
          )}
          {server.phase === "error" && (
            <div className="empty-state" role="alert">
              Couldn&apos;t load your server alerts. {server.error}{" "}
              <button type="button" className="link-btn" onClick={() => void loadAlerts()}>
                Try again
              </button>
            </div>
          )}
          {server.phase === "ready" && server.alerts.length === 0 && (
            <div className="empty-state">
              No server alerts yet. Add a price level above, or create one with indicator conditions (RSI, MA and MACD crosses,
              Bollinger touches) that notifies you by push, Telegram, webhook or email.
            </div>
          )}
          {server.alerts.map((a) => (
            <ServerAlertCard key={a.id} alert={a} onSelect={p.onSelect} />
          ))}
        </>
      ) : (
        <div className={`${s.card} ${s.callout}`}>
          <span className={s.calloutTitle}>
            <AlertIcon name="cloud" /> Alerts that never sleep
          </span>
          <p>
            Sign in to run alerts on the server around the clock, with RSI, moving-average, MACD and Bollinger conditions,
            and get them by push, Telegram, webhook or email. Alerts below work on this device while the page is open.
          </p>
        </div>
      )}

      {(local.length > 0 || !signedIn) && (
        <div className={s.sectionLabel}>
          <span>On this device</span>
          {triggered.length > 0 && (
            <button type="button" className="link-btn" onClick={p.onClearTriggered}>
              Clear triggered
            </button>
          )}
        </div>
      )}
      {!signedIn && local.length === 0 && <div className="empty-state">No alerts yet. Set a level above or use the bell tool on the chart.</div>}
      {[...armed, ...triggered].map((a) => (
        <LocalAlertRow key={a.id} alert={a} onRemove={p.onRemove} onSelect={p.onSelect} />
      ))}

      <div className="alert-foot">
        {p.permission === "default" && (
          <button type="button" className="link-btn" onClick={p.onEnableNotifications}>
            Turn on browser notifications
          </button>
        )}
        {p.permission === "denied" && <span>Browser notifications are blocked for this site; you still get a sound and an on-screen alert.</span>}
        {!signedIn && <span>Device alerts are checked only while this page is open.</span>}
      </div>
    </div>
  );
}

function LocalAlertRow({ alert: a, onRemove, onSelect }: { alert: PriceAlert; onRemove: (id: string) => void; onSelect: (s: string) => void }) {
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
        {fired ? <AlertIcon name="check" size={14} /> : a.direction === "above" ? "↑" : "↓"}
      </span>
      <span className="alert-main">
        <b>{baseOf(a.symbol)}</b>
        <small>/{quoteOf(a.symbol)}</small> {a.direction === "above" ? "rises to" : "falls to"} <b className="num">{formatPrice(a.price)}</b>
        <span className="alert-sub">{fired ? `Triggered ${new Date(a.triggeredAt!).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}` : "Waiting"}</span>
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
