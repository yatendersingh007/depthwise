"use client";

import { useEffect, useId, useState } from "react";
import { formatDateTime, formatPrice } from "@/lib/format";
import { baseOf, quoteOf } from "@/lib/markets";
import { loadJson, saveJson } from "@/lib/storage";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { Icon } from "@/components/shell/Icon";
import type { LocalAlert } from "./addAlert";
import { EDITOR_OVERLAY_ID, editorTitle, type EditorData } from "./AlertEditor";
import { alertStatus, FILTER_LABEL, localStatus, matchesQuery, newAlertInput, STATUS_FILTERS, STATUS_LABEL, type StatusFilter } from "./describe";
import { AlertIcon } from "./icons";
import QuickAdd, { focusQuickAdd } from "./QuickAdd";
import ServerAlertCard from "./ServerAlertCard";
import { loadAlerts, useServerAlerts } from "./store";
import type { ManagerProps } from "./AlertManager";
import s from "./alerts.module.css";

const PREPROMPT_KEY = "tradeview:alerts.notify-preprompt-dismissed";

export default function AlertsView({ p, signedIn }: { p: ManagerProps; signedIn: boolean }) {
  const ws = useWorkspace();
  const server = useServerAlerts();
  const searchId = useId();
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [prepromptDismissed, setPrepromptDismissed] = useState(true);
  useEffect(() => setPrepromptDismissed(loadJson<boolean>(PREPROMPT_KEY, false)), []);

  const local = p.alerts.filter((a) => !a.id.startsWith("srv:"));
  const armed = local.filter((a) => !a.triggeredAt);
  const usage = server.usage;
  const full = usage != null && usage.active >= usage.limit;
  const now = Date.now();

  // One status for every alert, server or device, so the chips and the search cover both lists.
  const serverStatus = server.alerts.map((a) => alertStatus(a, now));
  const localStatuses = local.map(localStatus);
  const counts: Record<StatusFilter, number> = { all: serverStatus.length + localStatuses.length, active: 0, paused: 0, triggered: 0, expired: 0 };
  for (const st of [...serverStatus, ...localStatuses]) counts[st]++;
  const chips = STATUS_FILTERS.filter((f) => f === "all" || f === "active" || counts[f] > 0 || f === filter);

  const shownServer = server.alerts.filter((a, i) => (filter === "all" || serverStatus[i] === filter) && matchesQuery(a, query));
  const shownLocal = local
    .filter((a, i) => (filter === "all" || localStatuses[i] === filter) && matchesQuery(a, query))
    // Waiting first, then the triggered ones, newest first.
    .sort((a, b) => Number(a.triggeredAt != null) - Number(b.triggeredAt != null) || (b.triggeredAt ?? 0) - (a.triggeredAt ?? 0));
  const triggeredCount = local.length - armed.length;
  const narrowed = filter !== "all" || query.trim() !== "";
  const shownCount = shownServer.length + shownLocal.length;
  const total = counts.all;

  const openEditor = () => {
    const draft = newAlertInput(p.symbol, ws.interval, p.price);
    ws.openOverlay(EDITOR_OVERLAY_ID, { draft, price: p.price, overlayTitle: editorTitle(draft, false) } satisfies EditorData);
  };

  const showPreprompt = p.permission === "default" && armed.length > 0 && !prepromptDismissed;
  const dismissPreprompt = () => {
    setPrepromptDismissed(true);
    saveJson(PREPROMPT_KEY, true);
  };

  return (
    <div className={s.view}>
      <QuickAdd symbol={p.symbol} price={p.price} serverSide={signedIn} onAdd={(sym, level, ref) => p.onAdd(sym, level, ref, { interval: ws.interval })} />

      {showPreprompt && (
        <div className={`${s.card} ${s.callout}`} role="region" aria-label="Browser notifications">
          <span className={s.calloutTitle}>
            <Icon name="bell" size={16} /> Get notified outside this tab?
          </span>
          <p>Your browser can show a notification when a device alert fires, even if TradeView is in the background. It will ask you to allow it.</p>
          <div className={s.calloutActions}>
            <button type="button" className="btn small primary" onClick={p.onEnableNotifications}>
              Turn on notifications
            </button>
            <button type="button" className="btn small" onClick={dismissPreprompt}>
              Not now
            </button>
          </div>
        </div>
      )}

      {signedIn && (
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
      )}

      {total > 0 && (
        <div className={s.filters}>
          <div className={`pill-tabs ${s.chipsBar}`} role="group" aria-label="Show alerts by status">
            {chips.map((f) => (
              <button key={f} type="button" className={`pill-tab ${filter === f ? "active" : ""}`} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                {FILTER_LABEL[f]} <span className="num muted">{counts[f]}</span>
              </button>
            ))}
          </div>
          <div className={s.search}>
            <label htmlFor={searchId} className="sr-only">
              Search alerts
            </label>
            <AlertIcon name="search" size={14} />
            <input
              id={searchId}
              className="input"
              type="search"
              placeholder="Search symbol or name"
              autoComplete="off"
              spellCheck={false}
              value={query}
              data-esc-layer=""
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Esc clears the search first, and stays inside the panel.
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                }
              }}
            />
          </div>
          <p className={`${s.hint} sr-only`} aria-live="polite">
            {narrowed ? `${shownCount} of ${total} alerts shown` : ""}
          </p>
        </div>
      )}

      {signedIn && (
        <>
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
          {server.phase === "ready" && total === 0 && (
            <div className="empty-state">
              No alerts yet. Add a price level above, or create one with indicator conditions (RSI, MA and MACD crosses, Bollinger touches) that notifies
              you by push, Telegram, webhook or email.
              <div className={s.emptyActions}>
                <button type="button" className="btn small" onClick={focusQuickAdd}>
                  Set a price level
                </button>
                <button type="button" className="btn small primary" onClick={openEditor} disabled={full}>
                  New alert
                </button>
              </div>
            </div>
          )}
          {shownServer.map((a) => (
            <ServerAlertCard key={a.id} alert={a} onSelect={p.onSelect} />
          ))}
        </>
      )}

      {!signedIn && (
        <div className={`${s.card} ${s.callout}`}>
          <span className={s.calloutTitle}>
            <AlertIcon name="cloud" /> Alerts that never sleep
          </span>
          <p>
            Sign in to run alerts on the server around the clock, with RSI, moving-average, MACD and Bollinger conditions, and get them by push,
            Telegram, webhook or email. Alerts below work on this device while the page is open.
          </p>
        </div>
      )}

      {(shownLocal.length > 0 || (!signedIn && !narrowed)) && (
        <div className={s.sectionLabel}>
          <span>On this device</span>
          {triggeredCount > 0 && (
            <button type="button" className="link-btn" onClick={p.onClearTriggered}>
              Clear triggered
            </button>
          )}
        </div>
      )}
      {!signedIn && local.length === 0 && (
        <div className="empty-state">
          No alerts yet. Set a level above, or use the bell tool on the chart.
          <div className={s.emptyActions}>
            <button type="button" className="btn small" onClick={focusQuickAdd}>
              Set a price level
            </button>
          </div>
        </div>
      )}
      {shownLocal.map((a) => (
        <LocalAlertRow key={a.id} alert={a} onRemove={p.onRemove} onSelect={p.onSelect} />
      ))}

      {narrowed && shownCount === 0 && total > 0 && (
        <div className="empty-state">
          No alerts match{query.trim() ? ` “${query.trim()}”` : ""}
          {filter !== "all" ? ` among ${FILTER_LABEL[filter].toLowerCase()} alerts` : ""}.
          <div className={s.emptyActions}>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setQuery("");
                setFilter("all");
              }}
            >
              Show all alerts
            </button>
          </div>
        </div>
      )}

      <div className="alert-foot">
        {p.permission === "default" && !showPreprompt && (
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

function LocalAlertRow({ alert: a, onRemove, onSelect }: { alert: LocalAlert; onRemove: (id: string) => void; onSelect: (s: string) => void }) {
  const fired = a.triggeredAt != null;
  const status = localStatus(a);
  return (
    <div className={`alert-row ${fired ? "fired" : ""}`}>
      <button type="button" className="wl-main" onClick={() => onSelect(a.symbol)} title="Show on chart">
        <span className="alert-icon" aria-hidden>
          {fired ? <AlertIcon name="check" size={14} /> : a.direction === "above" ? "↑" : "↓"}
        </span>
        <span className="alert-main">
          <b>{baseOf(a.symbol)}</b>
          <small>/{quoteOf(a.symbol)}</small> {a.direction === "above" ? "rises to" : "falls to"} <b className="num">{formatPrice(a.price)}</b>
          <span className="alert-sub">
            <span className={status === "triggered" ? "badge badge-warn" : "badge badge-accent"}>{STATUS_LABEL[status]}</span>{" "}
            {a.interval && <span className="badge">{intervalLabel(a.interval)}</span>}
            {fired ? ` ${formatDateTime(a.triggeredAt!)}` : " Checked against the live price"}
          </span>
        </span>
      </button>
      <button
        type="button"
        className="wl-remove"
        title="Delete alert"
        aria-label={`Delete ${a.symbol} alert at ${formatPrice(a.price)}`}
        onClick={() => onRemove(a.id)}
      >
        <Icon name="close" size={14} />
      </button>
    </div>
  );
}
