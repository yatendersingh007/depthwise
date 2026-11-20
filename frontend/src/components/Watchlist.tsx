"use client";

import { useEffect, useRef, useState } from "react";
import { fetchTickers } from "@/lib/api";
import { formatPrice } from "@/lib/format";
import type { Ticker } from "@/lib/types";
import { useTickerStream } from "@/hooks/useMarketSocket";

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
        {symbols.length === 0 && <div className="wl-empty">Use ☆ in symbol search to add pairs.</div>}
        {symbols.map((s) => {
          const t = tickers[s];
          const dir = t ? (t.changePct >= 0 ? "up" : "down") : "";
          return (
            <div key={s} className={`wl-row ${s === active ? "active" : ""}`} onClick={() => onSelect(s)}>
              <span className="wl-sym">
                {s.replace(/USDT$/, "")}
                <small>/USDT</small>
              </span>
              <span className={`wl-price ${flash[s] ? `flash-${flash[s]}` : ""}`}>{t ? formatPrice(t.price) : "—"}</span>
              <span className={`wl-chg ${dir}`}>
                {t ? `${t.changePct >= 0 ? "+" : ""}${t.changePct.toFixed(2)}%` : "—"}
              </span>
              <button
                className="wl-remove"
                title="Remove"
                onClick={(e) => {
                  e.stopPropagation();
                  onRemove(s);
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
