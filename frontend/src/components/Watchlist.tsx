"use client";

import { useEffect, useRef, useState } from "react";
import { fetchTickers } from "@/lib/api";
import { formatPrice } from "@/lib/format";
import type { Ticker } from "@/lib/types";
import { useTickerStream } from "@/hooks/useMarketSocket";
import { activateOnKey } from "@/lib/a11y";
import { baseOf, quoteOf } from "@/lib/markets";
import { Icon } from "./shell/Icon";
import MarketBadges from "./MarketBadges";

interface Props {
  symbols: string[];
  active: string;
  onSelect: (s: string) => void;
  onRemove: (s: string) => void;
}

type Flash = "up" | "down" | undefined;

export default function Watchlist({ symbols, active, onSelect, onRemove }: Props) {
  const [tickers, setTickers] = useState<Record<string, Ticker>>({});
  const [flash, setFlash] = useState<Record<string, Flash>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  // Snapshot via REST so the list fills instantly, then stream updates.
  const key = symbols.join(",");
  useEffect(() => {
    if (!key) return;
    fetchTickers(key.split(","))
      .then((list) => setTickers((prev) => ({ ...Object.fromEntries(list.map((t) => [t.symbol, t])), ...prev })))
      .catch(() => {});
  }, [key]);

  useTickerStream(symbols, (t) => {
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
            <div
              key={s}
              className={`wl-row ${s === active ? "active" : ""}`}
              role="button"
              tabIndex={0}
              aria-current={s === active ? "true" : undefined}
              aria-label={`Show ${s}`}
              onClick={() => onSelect(s)}
              onKeyDown={activateOnKey(() => onSelect(s))}
            >
              <span className="wl-sym">
                {baseOf(s)}
                <small>/{quoteOf(s)}</small>
                <MarketBadges symbol={s} />
              </span>
              <span className={`wl-price num ${flash[s] ? `flash-${flash[s]}` : ""}`}>{t ? formatPrice(t.price) : "—"}</span>
              <span className={`wl-chg num ${dir}`}>
                {t ? `${t.changePct >= 0 ? "+" : ""}${t.changePct.toFixed(2)}%` : "—"}
              </span>
              <button
                className="wl-remove"
                title="Remove"
                aria-label={`Remove ${s} from watchlist`}
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(s);
                }}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <Icon name="close" size={14} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
