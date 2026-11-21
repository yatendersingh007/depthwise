"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { fetchSymbols } from "@/lib/api";
import type { SymbolInfo } from "@/lib/types";

interface Props {
  symbol: string;
  watchlist: string[];
  onSelect: (symbol: string) => void;
  onToggleWatch: (symbol: string) => void;
}

const POPULAR = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT", "ADAUSDT", "AVAXUSDT"];

let symbolsPromise: Promise<SymbolInfo[]> | null = null;

export default function SymbolSearch({ symbol, watchlist, onSelect, onToggleWatch }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [symbols, setSymbols] = useState<SymbolInfo[]>([]);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    symbolsPromise ??= fetchSymbols("USDT").catch((e) => {
      symbolsPromise = null;
      throw e;
    });
    symbolsPromise.then(setSymbols).catch(() => {});
    inputRef.current?.focus();
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Ctrl/Cmd+K or "/" opens search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === "INPUT";
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)) {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const results = useMemo(() => {
    const q = query.trim().toUpperCase().replace("/", "");
    if (!q) {
      const set = new Set(symbols.map((s) => s.symbol));
      return POPULAR.filter((s) => set.size === 0 || set.has(s)).map(
        (s) => symbols.find((x) => x.symbol === s) ?? { symbol: s, baseAsset: s.replace(/USDT$/, ""), quoteAsset: "USDT" },
      );
    }
    const starts = symbols.filter((s) => s.baseAsset.startsWith(q) || s.symbol.startsWith(q));
    const contains = symbols.filter((s) => !starts.includes(s) && s.symbol.includes(q));
    return [...starts, ...contains].slice(0, 50);
  }, [query, symbols]);

  useEffect(() => setActive(0), [query]);

  const choose = (s: string) => {
    onSelect(s);
    setOpen(false);
    setQuery("");
  };

  return (
    <div className="symbol-search" ref={rootRef}>
      <button className="symbol-btn" onClick={() => setOpen((o) => !o)} title="Search symbol (Ctrl+K)" aria-haspopup="dialog" aria-expanded={open}>
        <SearchIcon />
        <span>{symbol}</span>
      </button>
      {open && (
        <div className="dropdown search-dropdown">
          <input
            ref={inputRef}
            className="search-input"
            placeholder="Search e.g. BTC, ETHUSDT…"
            aria-label="Search symbols"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter" && results[active]) {
                choose(results[active].symbol);
              } else if (e.key === "Escape") {
                setOpen(false);
              }
            }}
          />
          <div className="search-results">
            {!query && <div className="search-section">Popular</div>}
            {results.length === 0 && <div className="search-empty">No matches</div>}
            {results.map((s, i) => {
              const watched = watchlist.includes(s.symbol);
              return (
                <div
                  key={s.symbol}
                  className={`search-row ${i === active ? "active" : ""}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => choose(s.symbol)}
                >
                  <span className="search-base">{s.baseAsset}</span>
                  <span className="search-quote">/{s.quoteAsset}</span>
                  <button
                    className={`star ${watched ? "on" : ""}`}
                    title={watched ? "Remove from watchlist" : "Add to watchlist"}
                    aria-label={`${watched ? "Remove" : "Add"} ${s.symbol} ${watched ? "from" : "to"} watchlist`}
                    aria-pressed={watched}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleWatch(s.symbol);
                    }}
                  >
                    {watched ? "★" : "☆"}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  );
}
