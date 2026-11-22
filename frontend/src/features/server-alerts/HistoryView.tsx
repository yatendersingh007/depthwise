"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "@/components/shell/Icon";
import { formatDateTime, formatPrice } from "@/lib/format";
import { useWorkspace } from "@/lib/workspace";
import { CHANNEL_LABEL, deliveryCode, deliveryText } from "./describe";
import { AlertIcon } from "./icons";
import { describeLocal, type LocalAlert } from "./local";
import { clearHistory, errorMessage, loadEvents, loadMoreEvents, useAlertEvents } from "./store";
import type { AlertEvent, Channel } from "./types";
import s from "./alerts.module.css";

interface HistoryProps {
  signedIn: boolean;
  local: LocalAlert[];
  onSelect: (symbol: string) => void;
  /** Empty-state action: back to the list with the price field focused. */
  onCreate: () => void;
}

/** Server firing log when signed in; the device's triggered alerts otherwise. */
export default function HistoryView({ signedIn, local, onSelect, onCreate }: HistoryProps) {
  return (
    <div className={s.view}>
      {signedIn ? <ServerHistory onSelect={onSelect} onCreate={onCreate} /> : <LocalHistory alerts={local} onSelect={onSelect} onCreate={onCreate} />}
    </div>
  );
}

function EmptyHistory({ children, onCreate }: { children: ReactNode; onCreate: () => void }) {
  return (
    <div className="empty-state">
      {children}
      <div className={s.emptyActions}>
        <button type="button" className="btn small" onClick={onCreate}>
          Set an alert
        </button>
      </div>
    </div>
  );
}

function ServerHistory({ onSelect, onCreate }: { onSelect: (symbol: string) => void; onCreate: () => void }) {
  const ws = useWorkspace();
  const { phase, events, hasMore, error } = useAlertEvents();
  const [loadingMore, setLoadingMore] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    void loadEvents();
  }, []);

  const clear = async () => {
    setClearing(true);
    try {
      await clearHistory();
      ws.notify({ kind: "fill", title: "History cleared", body: "Alerts keep running; new firings will be logged here." });
    } catch (err) {
      ws.notify({ kind: "error", title: "Couldn't clear the history", body: errorMessage(err) });
    } finally {
      setClearing(false);
      setConfirming(false);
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
  if (events.length === 0)
    return <EmptyHistory onCreate={onCreate}>Nothing has fired yet. Every firing of a server alert is logged here with how it was delivered.</EmptyHistory>;

  return (
    <>
      <div className={s.sectionLabel}>
        <span>Last {events.length} firings</span>
        {confirming ? (
          <span className={s.confirm} role="group" aria-label="Clear all alert history?">
            <span>Clear all? This can&apos;t be undone.</span>
            <button type="button" className="btn small" disabled={clearing} onClick={() => void clear()}>
              Clear
            </button>
            <button
              type="button"
              className="btn small"
              autoFocus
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
          <button type="button" className="link-btn" onClick={() => setConfirming(true)}>
            Clear
          </button>
        )}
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
          // Delivery status is not price direction: neutral when it went out, the warn tint when it failed, and always in words.
          <ul className={s.deliveries} aria-label="Delivery">
            {deliveries.map(([c, d]) => (
              <li key={c} className={`badge ${d.ok ? "" : "badge-warn"} ${s.delivery}`} title={deliveryText(d)}>
                <AlertIcon name={d.ok ? "check" : "warn"} size={12} />
                <span>{CHANNEL_LABEL[c]}</span>
                <span className={`num ${s.deliveryCode}`}>{deliveryCode(d)}</span>
                <span className="sr-only">: {deliveryText(d)}</span>
              </li>
            ))}
          </ul>
        )}
        {deliveries.some(([, d]) => !d.ok) && (
          <p className={s.deliveryError}>
            {deliveries
              .filter(([, d]) => !d.ok)
              .map(([c, d]) => `${CHANNEL_LABEL[c]}: ${deliveryText(d)}`)
              .join(" · ")}
          </p>
        )}
      </div>
    </li>
  );
}

function LocalHistory({ alerts, onSelect, onCreate }: { alerts: LocalAlert[]; onSelect: (symbol: string) => void; onCreate: () => void }) {
  const firedAt = (a: LocalAlert) => a.triggeredAt ?? a.lastFiredAt;
  const fired = alerts.filter((a) => firedAt(a) != null).sort((a, b) => firedAt(b)! - firedAt(a)!);
  if (fired.length === 0)
    return <EmptyHistory onCreate={onCreate}>No device alerts have triggered yet. Sign in to keep a full history of server alerts.</EmptyHistory>;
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
              <time className="muted">{formatDateTime(firedAt(a)!)}</time>
            </div>
            <span className={`${s.eventMsg} num`}>
              {a.name ? `${a.name} · ` : ""}
              {a.rules?.length ? describeLocal(a) : `${a.direction === "above" ? "Rose to" : "Fell to"} ${formatPrice(a.price)}`}
              {a.fireCount && a.fireCount > 1 ? ` · ${a.fireCount}×` : ""}
            </span>
          </div>
        </li>
      ))}
    </ol>
  );
}
