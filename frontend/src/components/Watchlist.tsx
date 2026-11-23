"use client";

import { useEffect, useRef, useState } from "react";
import { fetchTickers } from "@/lib/api";
import { formatPrice } from "@/lib/format";
import type { Ticker } from "@/lib/types";
import { onStreamAccess, useTickerStream } from "@/hooks/useMarketSocket";
import { useAuth } from "@/hooks/useAuth";
import { useIndiaStatus, useIndiaVersion } from "@/hooks/useIndiaData";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { accessOfError, INDIA_DEFAULTS, INDIA_UNAVAILABLE, isIndianSymbol, refusedInBatch } from "@/lib/indianData";
import { useWorkspace } from "@/lib/workspace";
import { baseOf, feedMetaOf, quoteOf, sessionFeedBadge, type FeedMeta } from "@/lib/markets";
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
  const ws = useWorkspace();
  const auth = useAuth();
  const india = useIndiaStatus();
  const indiaVersion = useIndiaVersion();
  // The "India" group: only for visitors the server serves Indian data to, so nobody sees rows that can't load.
  const indiaGroup = india.connected ? INDIA_DEFAULTS.filter((s) => !symbols.includes(s)) : [];
  const all = [...symbols, ...indiaGroup];
  /** Indian markets the server refused this visitor: a dash and a quiet note, never a retry loop. */
  const [refused, setRefused] = useState<ReadonlySet<string>>(() => new Set());
  const [tickers, setTickers] = useState<Record<string, Ticker>>({});
  const [flash, setFlash] = useState<Record<string, Flash>>({});
  const [feeds, setFeeds] = useState<Record<string, FeedMeta>>({});
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), FRESHNESS_TICK_MS);
    return () => clearInterval(id);
  }, []);
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  // Snapshot via REST so the list fills instantly, then stream updates. Refused Indian rows are asked
  // for again only when who is asking changes (sign-in, sign-out).
  const key = all.join(",");
  const retry = all.some(isIndianSymbol) ? indiaVersion : 0;
  useEffect(() => {
    if (!key) return;
    const asked = key.split(",");
    setRefused(new Set());
    fetchTickers(asked)
      .then((list) => {
        const gone = refusedInBatch(asked, list);
        if (gone.length) setRefused(new Set(gone));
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
      .catch((err) => {
        // A batch of Indian markets only, all refused: the server answers 401/403 for the batch.
        if (accessOfError(err)) setRefused(new Set(asked.filter(isIndianSymbol)));
      });
  }, [key, retry]);

  // A refused live stream (or the server stopping the Indian feed) marks the row too.
  const indianKey = all.filter(isIndianSymbol).join(",");
  useEffect(() => {
    const offs = indianKey
      .split(",")
      .filter(Boolean)
      .map((s) => onStreamAccess("ticker", s, () => setRefused((prev) => (prev.has(s) ? prev : new Set([...prev, s])))));
    return () => offs.forEach((off) => off());
  }, [indianKey]);

  useTickerStream(all, (t, meta) => {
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
  const anyLive = all.some((s) => feeds[s] && sessionFeedBadge(s, feeds[s], Math.max(now, feeds[s].asOf)).tone === "live");
  const anyRefused = all.some((s) => refused.has(s) && !tickers[s]);

  const row = (s: string, group: "mine" | "india") => {
    const t = tickers[s];
    const dir = t ? (t.changePct >= 0 ? "up" : "down") : "";
    const na = !t && refused.has(s);
    return (
      <div key={s} className={`wl-row ${s === active ? "active" : ""}`}>
        <button type="button" className="wl-main" aria-current={s === active ? "true" : undefined} onClick={() => onSelect(s)}>
          <span className="wl-sym" title={s}>
            {baseOf(s)}
            {/* Indian instruments are all in INR: the suffix would only crowd out names like BANKNIFTY. */}
            {s.startsWith("DHAN:") ? null : <small>/{quoteOf(s)}</small>}
            <MarketBadges symbol={s} compact feed={feeds[s]} now={Math.max(now, feeds[s]?.asOf ?? 0)} />
          </span>
          <span className={`wl-price num ${flash[s] ? `flash-${flash[s]}` : ""}`} title={na ? INDIA_UNAVAILABLE : undefined}>
            {t ? formatPrice(t.price) : "—"}
            {na && <span className="sr-only">{INDIA_UNAVAILABLE}</span>}
          </span>
          <span className={`wl-chg num ${dir}`}>{t ? `${t.changePct >= 0 ? "+" : ""}${t.changePct.toFixed(2)}%` : "—"}</span>
        </button>
        {group === "mine" ? (
          <button type="button" className="wl-remove" title="Remove" aria-label={`Remove ${s} from watchlist`} onClick={() => onRemove(s)}>
            <Icon name="close" size={14} />
          </button>
        ) : (
          <button type="button" className="wl-remove" title="Add to my watchlist" aria-label={`Add ${s} to watchlist`} onClick={() => ws.toggleWatch(s)}>
            ☆
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="watchlist">
      <div className="wl-cols">
        <span>Symbol</span>
        <span>Last</span>
        <span>24h %</span>
      </div>
      <div className="wl-body">
        {symbols.length === 0 && <div className="empty-state">Your watchlist is empty. Star a pair in symbol search (Ctrl+K) to add it.</div>}
        {symbols.map((s) => row(s, "mine"))}
        {indiaGroup.length > 0 && (
          <div role="group" aria-label="India">
            <div className="wl-group">India</div>
            {indiaGroup.map((s) => row(s, "india"))}
          </div>
        )}
      </div>
      {anyRefused && (
        <p className="wl-key wl-na">
          {INDIA_UNAVAILABLE}.
          {auth.status === "anonymous" && (
            <button type="button" className="link-btn" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn)}>
              Sign in
            </button>
          )}
        </p>
      )}
      {anyLive && (
        <p className="wl-key">
          <span className="wl-key-dot" aria-hidden /> Streaming live. Delayed or closed markets are labelled.
        </p>
      )}
    </div>
  );
}
