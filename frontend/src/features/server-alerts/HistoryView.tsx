"use client";

import { useEffect, useState } from "react";
import { Icon } from "@/components/shell/Icon";
import { formatDateTime, formatPrice } from "@/lib/format";
import type { PriceAlert } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { CHANNEL_LABEL } from "./describe";
import { clearHistory, errorMessage, loadEvents, loadMoreEvents, useAlertEvents } from "./store";
import type { AlertEvent, Channel } from "./types";
import s from "./alerts.module.css";

/** Server firing log when signed in; the device's triggered alerts otherwise. */
export default function HistoryView({ signedIn, local, onSelect }: { signedIn: boolean; local: PriceAlert[]; onSelect: (symbol: string) => void }) {
  return <div className={s.view}>{signedIn ? <ServerHistory onSelect={onSelect} /> : <LocalHistory alerts={local} onSelect={onSelect} />}</div>;
}

function ServerHistory({ onSelect }: { onSelect: (symbol: string) => void }) {
  const ws = useWorkspace();
  const { phase, events, hasMore, error } = useAlertEvents();
  const [loadingMore, setLoadingMore] = useState(false);

  useEffect(() => {
    void loadEvents();
  }, []);

  const clear = async () => {
    if (!window.confirm("Clear all alert history? This can't be undone.")) return;
    try {
      await clearHistory();
    } catch (err) {
      ws.notify({ kind: "error", title: "Couldn't clear the history", body: errorMessage(err) });
    }
  };

  if (phase === "idle" || (phase === "loading" && events.length === 0)) {
    return (
      <div className={s.stack} aria-busy="true" aria-label="Loading history">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={`skeleton ${s.skeletonCard}`} />
        ))}
      </div>
    );
  }
  if (phase === "error" && events.length === 0) {
    return (
      <div className="empty-state" role="alert">
        Couldn&apos;t load the alert history. {error}{" "}
        <button type="button" className="link-btn" onClick={() => void loadEvents()}>
          Try again
        </button>
      </div>
    );
  }
  if (events.length === 0) return <div className="empty-state">Nothing has fired yet. Every firing of a server alert is logged here with how it was delivered.</div>;

  return (
    <>
      <div className={s.sectionLabel}>
        <span>Last {events.length} firings</span>
        <button type="button" className="link-btn" onClick={() => void clear()}>
          Clear
        </button>
      </div>
      <ol className={s.list} aria-label="Alert history">
        {events.map((e) => (
          <EventRow key={e.id} event={e} onSelect={onSelect} />
        ))}
      </ol>
      {error && <p className={s.fieldError} role="alert">{error}</p>}
      {hasMore && (
        <button
          type="button"
          className="btn small"
          disabled={loadingMore}
          onClick={async () => {
            setLoadingMore(true);
            await loadMoreEvents();
            setLoadingMore(false);
          }}
        >
          {loadingMore ? "Loading…" : "Load older"}
        </button>
      )}
    </>
  );
}

function EventRow({ event: e, onSelect }: { event: AlertEvent; onSelect: (symbol: string) => void }) {
  const deliveries = Object.entries(e.deliveries) as [Channel, NonNullable<AlertEvent["deliveries"][Channel]>][];
  return (
    <li className={s.event}>
      <span className={s.eventIcon} aria-hidden>
        <Icon name="bell" size={14} />
      </span>
      <div className={s.eventBody}>
        <div className={s.eventTop}>
          <button type="button" className={s.symbolBtn} onClick={() => onSelect(e.symbol)} title="Show on chart">
            {e.alertName}
          </button>
          <time className="muted" dateTime={new Date(e.firedAt).toISOString()}>
            {formatDateTime(e.firedAt)}
          </time>
        </div>
        <span className={s.eventMsg}>
          {e.message} <span className="num">· {formatPrice(e.price)}</span>
        </span>
        {deliveries.length > 0 && (
          <div className={s.deliveries}>
            {deliveries.map(([c, d]) => (
              <span key={c} className={`badge ${d.ok ? "badge-up" : "badge-down"}`} title={d.ok ? `Delivered${d.attempts > 1 ? ` after ${d.attempts} attempts` : ""}` : d.error}>
                {d.ok ? "✓" : "✕"} {CHANNEL_LABEL[c]}
              </span>
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

function LocalHistory({ alerts, onSelect }: { alerts: PriceAlert[]; onSelect: (symbol: string) => void }) {
  const fired = alerts.filter((a) => a.triggeredAt).sort((a, b) => b.triggeredAt! - a.triggeredAt!);
  if (fired.length === 0) return <div className="empty-state">No device alerts have triggered yet. Sign in to keep a full history of server alerts.</div>;
  return (
    <ol className={s.list} aria-label="Triggered alerts">
      {fired.map((a) => (
        <li key={a.id} className={s.event}>
          <span className={s.eventIcon} aria-hidden>
            <Icon name="bell" size={14} />
          </span>
          <div className={s.eventBody}>
            <div className={s.eventTop}>
              <button type="button" className={s.symbolBtn} onClick={() => onSelect(a.symbol)} title="Show on chart">
                {a.symbol}
              </button>
              <time className="muted">{formatDateTime(a.triggeredAt!)}</time>
            </div>
            <span className={`${s.eventMsg} num`}>
              {a.direction === "above" ? "Rose to" : "Fell to"} {formatPrice(a.price)}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}
