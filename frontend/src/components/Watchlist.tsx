"use client";

import { useEffect, useRef, useState } from "react";
import { fetchTickers } from "@/lib/api";
import { formatPrice } from "@/lib/format";
import type { Ticker } from "@/lib/types";
import { useTickerStream } from "@/hooks/useMarketSocket";
import { baseOf, feedBadge, feedMetaOf, quoteOf, type FeedMeta } from "@/lib/markets";
import { Icon } from "./shell/Icon";
import MarketBadges from "./MarketBadges";

interface Props {
  symbols: string[];
  active: string;
  onSelect: (s: string) => void;
  onRemove: (s: string) => void;
}

type Flash = "up" | "down" | undefined;

/** Re-checks freshness this often so a stalled feed stops reading LIVE. */
const FRESHNESS_TICK_MS = 15_000;

export default function Watchlist({ symbols, active, onSelect, onRemove }: Props) {
  const [tickers, setTickers] = useState<Record<string, Ticker>>({});
  const [flash, setFlash] = useState<Record<string, Flash>>({});
  const [feeds, setFeeds] = useState<Record<string, FeedMeta>>({});
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), FRESHNESS_TICK_MS);
    return () => clearInterval(id);
  }, []);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  // Snapshot via REST so the list fills instantly, then stream updates.
  const key = symbols.join(",");
  useEffect(() => {
    if (!key) return;
    fetchTickers(key.split(","))
      .then((list) => {
        setTickers((prev) => ({ ...Object.fromEntries(list.map((t) => [t.symbol, t])), ...prev }));
        // The REST snapshot carries the same freshness stamp as the stream. Staleness is timed
        // from when this browser received it, so a skewed server clock can't flip the badge.
        const at = Date.now();
        const metas = list.flatMap((t) => {
          const m = feedMetaOf(t);
          return m ? [[t.symbol, { ...m, asOf: at }] as const] : [];
        });
        setFeeds((prev) => ({ ...Object.fromEntries(metas), ...prev }));
      })
      .catch(() => {});
  }, [key]);

  useTickerStream(symbols, (t, meta) => {
    if (meta) setFeeds((prev) => ({ ...prev, [t.symbol]: { ...meta, asOf: Date.now() } }));
    setTickers((prev) => {
      const old = prev[t.symbol];
      if (old && old.price !== t.price) {
        const dir: Flash = t.price > old.price ? "up" : "down";
        setFlash((f) => ({ ...f, [t.symbol]: dir }));
        clearTimeout(timers.current[t.symbol]);
        timers.current[t.symbol] = setTimeout(() => setFlash((f) => ({ ...f, [t.symbol]: undefined })), 600);
      }
      return { ...prev, [t.symbol]: t };
    });
  });

  // The live dot's meaning in plain view (its tooltip never shows on touch screens).
  const anyLive = symbols.some((s) => feeds[s] && feedBadge(feeds[s], Math.max(now, feeds[s].asOf)).tone === "live");

  return (
    <div className="watchlist">
      <div className="wl-cols">
        <span>Symbol</span>
        <span>Last</span>
        <span>24h %</span>
      </div>
      <div className="wl-body">
        {symbols.length === 0 && <div className="empty-state">Your watchlist is empty. Star a pair in symbol search (Ctrl+K) to add it.</div>}
        {symbols.map((s) => {
          const t = tickers[s];
          const dir = t ? (t.changePct >= 0 ? "up" : "down") : "";
          return (
            <div key={s} className={`wl-row ${s === active ? "active" : ""}`}>
              <button type="button" className="wl-main" aria-current={s === active ? "true" : undefined} onClick={() => onSelect(s)}>
                <span className="wl-sym">
                  {baseOf(s)}
                  <small>/{quoteOf(s)}</small>
                  <MarketBadges symbol={s} compact feed={feeds[s]} now={Math.max(now, feeds[s]?.asOf ?? 0)} />
                </span>
                <span className={`wl-price num ${flash[s] ? `flash-${flash[s]}` : ""}`}>{t ? formatPrice(t.price) : "—"}</span>
                <span className={`wl-chg num ${dir}`}>
                  {t ? `${t.changePct >= 0 ? "+" : ""}${t.changePct.toFixed(2)}%` : "—"}
                </span>
              </button>
              <button type="button" className="wl-remove" title="Remove" aria-label={`Remove ${s} from watchlist`} onClick={() => onRemove(s)}>
                <Icon name="close" size={14} />
              </button>
            </div>
          );
        })}
      </div>
      {anyLive && (
        <p className="wl-key">
          <span className="wl-key-dot" aria-hidden /> Streaming live. Delayed or closed markets are labelled.
        </p>
      )}
    </div>
  );
}
