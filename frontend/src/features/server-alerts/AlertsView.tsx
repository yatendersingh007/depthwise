"use client";

import { useEffect, useId, useState } from "react";
import { formatDateTime, formatPrice } from "@/lib/format";
import { baseOf, CHARTS_ONLY_NOTE, isChartsOnly, quoteOf } from "@/lib/markets";
import { loadJson, saveJson } from "@/lib/storage";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { Icon } from "@/components/shell/Icon";
import type { ManagerProps } from "./AlertManager";
import {
  alertStatus,
  bulkCounts,
  expiryText,
  FILTER_LABEL,
  localStatus,
  matchesQuery,
  newAlertInput,
  SORT_LABEL,
  sortAlerts,
  SORTS,
  STATUS_FILTERS,
  STATUS_LABEL,
  type AlertSort,
  type StatusFilter,
} from "./describe";
import { EDITOR_OVERLAY_ID, editorTitle, type EditorData } from "./editorData";
import { AlertIcon } from "./icons";
import { describeLocal, type LocalAlert } from "./local";
import QuickAdd, { focusQuickAdd } from "./QuickAdd";
import ServerAlertCard from "./ServerAlertCard";
import { bulkServerAlerts, errorMessage, loadAlerts, useServerAlerts } from "./store";
import type { BulkAction } from "./types";
import s from "./alerts.module.css";

const PREPROMPT_KEY = "tradeview:alerts.notify-preprompt-dismissed";
/** Sort order and the current-symbol filter, remembered in this browser. */
const LIST_PREFS_KEY = "tradeview:alerts.list-prefs";

interface ListPrefs {
  sort: AlertSort;
  thisSymbol: boolean;
}

const BULK_LABEL: Record<BulkAction, string> = { pause: "Pause", resume: "Resume", delete_inactive: "Delete inactive" };

export default function AlertsView({ p, signedIn }: { p: ManagerProps; signedIn: boolean }) {
  const ws = useWorkspace();
  const server = useServerAlerts();
  const searchId = useId();
  const sortId = useId();
  const [filter, setFilter] = useState<StatusFilter>("all");
  const [query, setQuery] = useState("");
  const [prefs, setPrefs] = useState<ListPrefs>({ sort: "newest", thisSymbol: false });
  const [prepromptDismissed, setPrepromptDismissed] = useState(true);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    setPrepromptDismissed(loadJson<boolean>(PREPROMPT_KEY, false));
    const saved = loadJson<Partial<ListPrefs>>(LIST_PREFS_KEY, {});
    setPrefs((cur) => ({ sort: SORTS.includes(saved.sort as AlertSort) ? (saved.sort as AlertSort) : cur.sort, thisSymbol: saved.thisSymbol === true }));
  }, []);
  const setPref = (patch: Partial<ListPrefs>) =>
    setPrefs((cur) => {
      const next = { ...cur, ...patch };
      saveJson(LIST_PREFS_KEY, next);
      return next;
    });

  const local = p.alerts.filter((a) => !a.id.startsWith("srv:"));
  const now = Date.now();
  const armed = local.filter((a) => localStatus(a, now) === "active");
  const usage = server.usage;
  const full = usage != null && usage.active >= usage.limit;

  // One status for every alert, server or device, so the chips and the search cover both lists.
  const inScope = (a: { symbol: string }) => !prefs.thisSymbol || a.symbol === p.symbol;
  const scopedServer = server.alerts.filter(inScope);
  const scopedLocal = local.filter(inScope);
  const serverStatus = new Map(scopedServer.map((a) => [a.id, alertStatus(a, now)]));
  const localStatuses = new Map(scopedLocal.map((a) => [a.id, localStatus(a, now)]));
  const counts: Record<StatusFilter, number> = { all: serverStatus.size + localStatuses.size, active: 0, paused: 0, triggered: 0, expired: 0 };
  for (const st of [...serverStatus.values(), ...localStatuses.values()]) counts[st]++;
  const chips = STATUS_FILTERS.filter((f) => f === "all" || f === "active" || counts[f] > 0 || f === filter);

  const shownServer = sortAlerts(
    scopedServer.filter((a) => (filter === "all" || serverStatus.get(a.id) === filter) && matchesQuery(a, query)).map((a) => ({ ...a, lastFired: a.lastTriggeredAt })),
    prefs.sort,
  );
  const shownLocal = sortAlerts(
    scopedLocal
      .filter((a) => (filter === "all" || localStatuses.get(a.id) === filter) && matchesQuery(a, query))
      .map((a) => ({ ...a, lastFired: a.triggeredAt ?? a.lastFiredAt ?? null })),
    prefs.sort,
  );
  const triggeredCount = local.filter((a) => a.triggeredAt != null).length;
  const narrowed = filter !== "all" || query.trim() !== "" || prefs.thisSymbol;
  const shownCount = shownServer.length + shownLocal.length;
  const total = server.alerts.length + local.length;
  const bulk = bulkCounts(shownServer, now);

  const openEditor = () => {
    const draft = newAlertInput(p.symbol, ws.interval, p.price);
    ws.openOverlay(EDITOR_OVERLAY_ID, { draft, price: p.price, overlayTitle: editorTitle(draft, false) } satisfies EditorData);
  };

  const runBulk = async (action: BulkAction) => {
    setBulkBusy(true);
    try {
      const r = await bulkServerAlerts(action, shownServer.map((a) => a.id));
      const what = action === "pause" ? "paused" : action === "resume" ? "resumed" : "deleted";
      ws.notify({
        kind: r.skipped > 0 ? "error" : "fill",
        title: `${r.changed} alert${r.changed === 1 ? "" : "s"} ${what}`,
        body: r.skipped > 0 ? `${r.skipped} not resumed. ${r.reason ?? ""}`.trim() : narrowed ? "Only the alerts shown were changed." : "",
      });
    } catch (err) {
      ws.notify({ kind: "error", title: `Couldn't ${BULK_LABEL[action].toLowerCase()} alerts`, body: errorMessage(err) });
    } finally {
      setBulkBusy(false);
      setConfirmDelete(false);
    }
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
          <p>Your browser can show a notification when a device alert fires, even if Depthwise is in the background. It will ask you to allow it.</p>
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

      <div className={s.toolbar}>
        {signedIn ? (
          usage ? (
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
          )
        ) : (
          <span className={s.hint}>Device alerts can hold several price rules, a message and their own sound.</span>
        )}
        <button
          type="button"
          className="btn small primary"
          onClick={openEditor}
          disabled={(signedIn && full) || isChartsOnly(p.symbol)}
          title={isChartsOnly(p.symbol) ? CHARTS_ONLY_NOTE : signedIn && full ? "Your plan's limit is reached: pause or delete an alert" : undefined}
        >
          <AlertIcon name="plus" size={14} /> New alert
        </button>
      </div>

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
          <div className={s.listBar}>
            <label className={s.inlineCheck}>
              <input type="checkbox" checked={prefs.thisSymbol} onChange={(e) => setPref({ thisSymbol: e.target.checked })} />
              Only {baseOf(p.symbol)}
            </label>
            <span className={s.sortWrap}>
              <AlertIcon name="sort" size={14} />
              <label htmlFor={sortId} className="sr-only">
                Sort alerts
              </label>
              <select id={sortId} className={`input ${s.select} ${s.sortSelect}`} value={prefs.sort} onChange={(e) => setPref({ sort: e.target.value as AlertSort })}>
                {SORTS.map((o) => (
                  <option key={o} value={o}>
                    {SORT_LABEL[o]}
                  </option>
                ))}
              </select>
            </span>
          </div>
          <p className={s.resultCount} aria-live="polite">
            {narrowed ? `${shownCount} of ${total} alert${total === 1 ? "" : "s"}` : `${total} alert${total === 1 ? "" : "s"}`}
          </p>
          {signedIn && shownServer.length > 1 && (
            <div className={s.bulk} role="group" aria-label={narrowed ? "Change the server alerts shown" : "Change all server alerts"}>
              {confirmDelete ? (
                <span className={s.confirm} role="group" aria-label="Delete inactive alerts?">
                  <span>
                    Delete {bulk.inactive} inactive alert{bulk.inactive === 1 ? "" : "s"}?
                  </span>
                  <button type="button" className="btn small" disabled={bulkBusy} onClick={() => void runBulk("delete_inactive")}>
                    Delete
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    autoFocus
                    onClick={() => setConfirmDelete(false)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.stopPropagation();
                        setConfirmDelete(false);
                      }
                    }}
                  >
                    Keep
                  </button>
                </span>
              ) : (
                <>
                  <span className={s.bulkLabel}>{narrowed ? "Shown:" : "All:"}</span>
                  <button type="button" className="btn small" disabled={bulkBusy || bulk.pausable === 0} onClick={() => void runBulk("pause")}>
                    Pause {bulk.pausable || ""}
                  </button>
                  <button type="button" className="btn small" disabled={bulkBusy || bulk.resumable === 0} onClick={() => void runBulk("resume")}>
                    Resume {bulk.resumable || ""}
                  </button>
                  <button type="button" className="btn small" disabled={bulkBusy || bulk.inactive === 0} onClick={() => setConfirmDelete(true)}>
                    Delete inactive
                  </button>
                </>
              )}
            </div>
          )}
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
              No alerts yet. Add a price level above, or set one with indicator rules (RSI, averages, MACD, Bollinger bands) that reaches you by push,
              Telegram, webhook or email.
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
            <ServerAlertCard key={a.id} alert={a} onSelect={p.onSelect} paused={server.pausedIds?.includes(a.id) ?? false} />
          ))}
        </>
      )}

      {!signedIn && (
        <div className={`${s.card} ${s.callout}`}>
          <span className={s.calloutTitle}>
            <AlertIcon name="cloud" /> Alerts that never sleep
          </span>
          <p>
            Sign in to run alerts on the server around the clock, with RSI, moving-average, MACD and Bollinger rules, and get them by push,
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
          No alerts yet. Set a level above, open New alert for ranges and several rules, or use the bell on the chart&apos;s price scale.
          <div className={s.emptyActions}>
            <button type="button" className="btn small" onClick={focusQuickAdd}>
              Set a price level
            </button>
            <button type="button" className="btn small primary" onClick={openEditor}>
              New alert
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
          {filter !== "all" ? ` among ${FILTER_LABEL[filter].toLowerCase()} alerts` : ""}
          {prefs.thisSymbol ? ` on ${p.symbol}` : ""}.
          <div className={s.emptyActions}>
            <button
              type="button"
              className="btn small"
              onClick={() => {
                setQuery("");
                setFilter("all");
                setPref({ thisSymbol: false });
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
  const ws = useWorkspace();
  const status = localStatus(a);
  const fired = a.triggeredAt ?? a.lastFiredAt;
  const expiry = status === "active" ? expiryText(a.expiresAt ?? null) : null;
  const edit = () =>
    ws.openOverlay(EDITOR_OVERLAY_ID, {
      local: a,
      overlayTitle: editorTitle({ symbol: a.symbol, interval: a.interval ?? ws.interval }, true),
    } satisfies EditorData);
  return (
    <div className={`alert-row ${status !== "active" ? "fired" : ""}`}>
      <button type="button" className="wl-main" onClick={() => onSelect(a.symbol)} title="Show on chart">
        <span className="alert-icon" aria-hidden>
          {status === "triggered" ? <AlertIcon name="check" size={14} /> : <AlertIcon name="bell" size={14} />}
        </span>
        <span className="alert-main">
          <b>{baseOf(a.symbol)}</b>
          <small>/{quoteOf(a.symbol)}</small> {a.name ? <span title={describeLocal(a)}>{a.name}</span> : <span className="num">{describeLocal(a).replace(/^Price /, "")}</span>}
          <span className="alert-sub">
            <span className={status === "triggered" ? "badge badge-warn" : status === "active" ? "badge badge-accent" : "badge"}>{STATUS_LABEL[status]}</span>{" "}
            {a.interval && <span className="badge">{intervalLabel(a.interval)}</span>}
            {a.repeat && <span className="badge">Repeats</span>}
            {fired != null ? ` Fired ${formatDateTime(fired)}${a.fireCount && a.fireCount > 1 ? ` · ${a.fireCount}×` : ""}` : " Checked against the live price"}
            {expiry ? ` · ${expiry}` : ""}
          </span>
        </span>
      </button>
      {status === "triggered" && (
        <button type="button" className="wl-remove" title="Restart: wait for the level again" aria-label={`Restart ${a.symbol} alert`} onClick={() => ws.alerts.restartLocal(a.id)}>
          <AlertIcon name="refresh" size={14} />
        </button>
      )}
      <button type="button" className="wl-remove" title="Edit alert" aria-label={`Edit ${a.symbol} alert`} onClick={edit}>
        <AlertIcon name="edit" size={14} />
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
