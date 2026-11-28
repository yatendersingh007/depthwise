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
import { changeDir, changeText } from "@/lib/marketLists";
import { useWorkspace } from "@/lib/workspace";
import { baseOf, feedMetaOf, quoteOf, sessionFeedBadge, type FeedMeta } from "@/lib/markets";
import MarketBadges from "./MarketBadges";

interface Props {
  symbols: readonly string[];
  active: string;
  onSelect: (s: string) => void;
  onRemove: (s: string) => void;
  /** Search text from the Markets panel: only rows whose symbol contains it are shown. */
  query?: string;
}

type Flash = "up" | "down" | undefined;

/** Re-checks freshness this often so a stalled feed stops reading LIVE. */
const FRESHNESS_TICK_MS = 15_000;

export default function Watchlist({ symbols, active, onSelect, onRemove, query = "" }: Props) {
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

  const q = query.trim().toUpperCase().replace(/\//g, "");
  const matches = (s: string) => !q || s.toUpperCase().includes(q);
  const mineShown = symbols.filter(matches);
  const indiaShown = indiaGroup.filter(matches);

  const row = (s: string, group: "mine" | "india") => {
    const t = tickers[s];
    // A big batch of Indian rows may not know the previous close yet: the change is a dash, not 0%.
    const pct = t && !t.changePending ? t.changePct : null;
    const dir = changeDir(pct);
    const known = dir !== "";
    const indian = s.startsWith("DHAN:");
    const na = !t && refused.has(s);
    return (
      <div key={s} className={`wl-row ${s === active ? "active" : ""}`}>
        {group === "mine" ? (
          <button type="button" className="wl-remove wl-star on" title="Remove from watchlist" aria-label={`Remove ${s} from watchlist`} aria-pressed onClick={() => onRemove(s)}>
            ★
          </button>
        ) : (
          <button type="button" className="wl-remove wl-star" title="Add to my watchlist" aria-label={`Add ${s} to watchlist`} aria-pressed={false} onClick={() => ws.toggleWatch(s)}>
            ☆
          </button>
        )}
        <button type="button" className="wl-main" aria-current={s === active ? "true" : undefined} onClick={() => onSelect(s)}>
          <span className="wl-sym" title={s}>
            {baseOf(s)}
            {/* Indian instruments are all in INR: the suffix would only crowd out names like BANKNIFTY. */}
            {indian ? null : <small>/{quoteOf(s)}</small>}
            {/* Indian rows keep only their freshness (LIVE dot, CLOSED): a DHAN source badge would squeeze names like BANKNIFTY. */}
            <MarketBadges symbol={s} compact feedOnly={indian} feed={feeds[s]} now={Math.max(now, feeds[s]?.asOf ?? 0)} />
          </span>
          <span className={`wl-price num ${flash[s] ? `flash-${flash[s]}` : ""}`} title={na ? INDIA_UNAVAILABLE : undefined}>
            {t ? formatPrice(t.price) : "--"}
            {na && <span className="sr-only">{INDIA_UNAVAILABLE}</span>}
          </span>
          <span className={`wl-chg num ${dir}`}>{known ? changeText(pct) : "--"}</span>
        </button>
      </div>
    );
  };

  return (
    <div className="watchlist">
      <div className="wl-cols">
        <span aria-hidden />
        <span>Symbol</span>
        <span>Last</span>
        <span>Chg %</span>
      </div>
      <div className="wl-body">
        {symbols.length === 0 && <div className="empty-state">Your watchlist is empty. Star a market in any Markets tab, or in symbol search (Ctrl+K), to add it.</div>}
        {symbols.length > 0 && q && mineShown.length === 0 && indiaShown.length === 0 && <div className="empty-state">No watchlist market matches “{query.trim()}”</div>}
        {mineShown.map((s) => row(s, "mine"))}
        {indiaShown.length > 0 && (
          <div role="group" aria-label="India">
            <div className="wl-group">India</div>
            {indiaShown.map((s) => row(s, "india"))}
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
