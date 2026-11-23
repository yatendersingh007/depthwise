"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import Watchlist from "@/components/Watchlist";
import { useAuth } from "@/hooks/useAuth";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { formatPrice } from "@/lib/format";
import { INDIA_UNAVAILABLE, isIndianSymbol } from "@/lib/indianData";
import {
  arrangeRows,
  categoriesFor,
  changeText,
  isCategoryId,
  nextSort,
  regionUnavailable,
  searchRows,
  windowOf,
  type CategoryId,
  type Chip,
  type ListRow,
  type Sort,
  type SortKey,
} from "@/lib/marketLists";
import { loadJson, saveJson } from "@/lib/storage";
import { useVenues } from "@/lib/useVenues";
import { useWorkspace } from "@/lib/workspace";
import { useCategoryRows, useRowQuotes } from "./useMarketList";
import styles from "./MarketsPanel.module.css";

/**
 * The sidebar's Markets tab (and the phone's Markets section): one browser for every market the
 * platform serves. The Watchlist is its first category; the others list whole venues (Binance spot
 * and perpetuals, US stock and commodity perpetuals, Indian indices, equities and futures through
 * Dhan) with search, Gainers/Losers chips, sortable Name / Last / Change columns and a star per row.
 * Long lists (thousands of NSE equities) are windowed: only the rows on screen are rendered, and
 * only their prices are fetched (useMarketList.ts).
 */

const PREFS_KEY = "tradeview:markets";
interface Prefs {
  cat: CategoryId;
  variants: Partial<Record<CategoryId, string>>;
  sort: Sort | null;
  chip: Chip;
}
const DEFAULT_PREFS: Prefs = { cat: "watchlist", variants: {}, sort: null, chip: "all" };

function readPrefs(): Prefs {
  const p = loadJson<Partial<Prefs>>(PREFS_KEY, {});
  const sortOk = p.sort && ["name", "price", "change"].includes(p.sort.key) && ["asc", "desc"].includes(p.sort.dir);
  return {
    cat: isCategoryId(p.cat) ? p.cat : "watchlist",
    variants: p.variants && typeof p.variants === "object" ? p.variants : {},
    sort: sortOk ? p.sort! : null,
    chip: p.chip === "gainers" || p.chip === "losers" ? p.chip : "all",
  };
}

const CHIPS: { id: Chip; label: string }[] = [
  { id: "all", label: "All" },
  { id: "gainers", label: "Gainers" },
  { id: "losers", label: "Losers" },
];

/** Row height (px): dense with a mouse, roomier for touch. Mirrors .row in the CSS module. */
const rowHeightFor = () => (typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches ? 48 : 40);

export default function MarketsPanel({ active, onSelect, shown }: { active: string; onSelect: (symbol: string) => void; shown: boolean }) {
  const ws = useWorkspace();
  const venues = useVenues();
  const hasIndia = venues.some((v) => v.id === "dhan");
  const cats = categoriesFor(hasIndia);
  const [prefs, setPrefs] = useState<Prefs>(DEFAULT_PREFS);
  const [query, setQuery] = useState("");
  // Saved choices load after mount (no SSR mismatch), and are kept per browser.
  useEffect(() => setPrefs(readPrefs()), []);
  const update = useCallback((patch: Partial<Prefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      saveJson(PREFS_KEY, next);
      return next;
    });
  }, []);

  const cat = cats.find((c) => c.id === prefs.cat) ?? cats[0];
  const variant = cat.variants ? (cat.variants.find((v) => v.id === prefs.variants[cat.id])?.id ?? cat.variants[0].id) : "";

  // Arrow keys move between category tabs (roving tabindex).
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = cats.findIndex((c) => c.id === cat.id);
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? cats.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const j = (to + cats.length) % cats.length;
    update({ cat: cats[j].id });
    tabRefs.current[j]?.focus();
  };
  useEffect(() => {
    tabRefs.current[cats.findIndex((c) => c.id === cat.id)]?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [cat.id, cats]);

  return (
    <div className={styles.panel}>
      <div className={styles.head}>
        <label className={styles.search}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden>
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={cat.id === "watchlist" ? "Search watchlist" : `Search ${cat.label === "F&O" ? "futures" : cat.label}`}
            aria-label={`Search ${cat.title}`}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <div className={styles.cats} role="tablist" aria-label="Market categories" onKeyDown={onTabKey}>
          {cats.map((c, i) => {
            const on = c.id === cat.id;
            return (
              <button
                key={c.id}
                ref={(el) => {
                  tabRefs.current[i] = el;
                }}
                type="button"
                role="tab"
                id={`mk-tab-${c.id}`}
                aria-selected={on}
                aria-controls="mk-panel"
                tabIndex={on ? 0 : -1}
                title={c.title}
                className={`${styles.cat} ${on ? styles.catOn : ""}`}
                onClick={() => update({ cat: c.id })}
              >
                {c.id === "watchlist" ? (
                  <>
                    <span aria-hidden className={styles.catStar}>
                      ★
                    </span>
                    <span className="sr-only">Watchlist</span>
                  </>
                ) : (
                  c.label
                )}
              </button>
            );
          })}
        </div>
        {cat.id !== "watchlist" && (
          <div className={styles.tools}>
            {cat.variants && (
              <div className={`seg ${styles.seg}`} role="group" aria-label={cat.id === "crypto" ? "Market type" : "Exchange"}>
                {cat.variants.map((v) => (
                  <button key={v.id} type="button" className={v.id === variant ? "on" : ""} aria-pressed={v.id === variant} onClick={() => update({ variants: { ...prefs.variants, [cat.id]: v.id } })}>
                    {v.label}
                  </button>
                ))}
              </div>
            )}
            <div className={styles.chips} role="group" aria-label="Show">
              {CHIPS.map((c) => (
                <button key={c.id} type="button" className={`${styles.chip} ${prefs.chip === c.id ? styles.chipOn : ""}`} aria-pressed={prefs.chip === c.id} onClick={() => update({ chip: c.id })}>
                  {c.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
      <div id="mk-panel" role="tabpanel" aria-labelledby={`mk-tab-${cat.id}`} className={styles.body}>
        {cat.id === "watchlist" ? (
          <Watchlist symbols={ws.watchlist} active={active} onSelect={onSelect} onRemove={ws.toggleWatch} query={query} />
        ) : (
          <MarketList
            key={`${cat.id}:${variant}`}
            cat={cat.id}
            label={cat.title}
            variant={variant}
            india={hasIndia}
            query={query}
            chip={prefs.chip}
            sort={prefs.sort}
            onSort={(key) => update({ sort: nextSort(prefs.sort, key) })}
            active={active}
            onSelect={onSelect}
            shown={shown}
          />
        )}
      </div>
    </div>
  );
}

interface ListProps {
  cat: CategoryId;
  label: string;
  variant: string;
  india: boolean;
  query: string;
  chip: Chip;
  sort: Sort | null;
  onSort: (key: SortKey) => void;
  active: string;
  onSelect: (symbol: string) => void;
  shown: boolean;
}

const NO_ROWS: ListRow[] = [];

function MarketList({ cat, label, variant, india, query, chip, sort, onSort, active, onSelect, shown }: ListProps) {
  const ws = useWorkspace();
  const auth = useAuth();
  const [attempt, setAttempt] = useState(0);
  const state = useCategoryRows(cat, variant, india, attempt);
  const rows = state.status === "ready" ? state.rows : NO_ROWS;

  // Windowing: measure the scroller, render only the rows in (and just around) view.
  const scroller = useRef<HTMLDivElement>(null);
  const [rowH, setRowH] = useState(40);
  const [view, setView] = useState({ top: 0, height: 600 });
  useLayoutEffect(() => {
    setRowH(rowHeightFor());
    const el = scroller.current;
    if (!el) return;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight || 600 });
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [state.status]);
  const frame = useRef(0);
  const onScroll = () => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      const el = scroller.current;
      if (el) setView({ top: el.scrollTop, height: el.clientHeight || 600 });
    });
  };

  const matched = useMemo(() => searchRows(rows, query), [rows, query]);
  // Prices: every Indian row is needed only when the order or the chip depends on values.
  const wantAll = chip !== "all" || sort?.key === "price" || sort?.key === "change";
  const [visible, setVisible] = useState<string[]>([]);
  const { quotes, refused } = useRowQuotes(matched, visible, { shown, wantAll });
  const byVolume = cat === "crypto" || cat === "us";
  const list = useMemo(() => arrangeRows(matched, quotes, chip, sort, byVolume), [matched, quotes, chip, sort, byVolume]);
  const { start, end } = windowOf(list.length, rowH, view.top, view.height);
  const slice = list.slice(start, end);
  const visibleKey = list
    .slice(Math.floor(view.top / rowH), Math.ceil((view.top + view.height) / rowH) + 1)
    .map((r) => r.symbol)
    .join(",");
  useEffect(() => setVisible(visibleKey ? visibleKey.split(",") : []), [visibleKey]);

  // A new search, chip or sort starts at the top.
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [query, chip, sort]);

  const pending = slice.some((r) => quotes.get(r.symbol)?.changePct === null);
  const sortBtn = (key: SortKey, text: string) => {
    const on = sort?.key === key;
    const dir = on ? sort!.dir : null;
    return (
      <button
        type="button"
        className={`${styles.sortBtn} ${on ? styles.sortOn : ""}`}
        onClick={() => onSort(key)}
        aria-label={`Sort by ${text.toLowerCase()}${dir ? (dir === "asc" ? ", ascending" : ", descending") : ""}`}
        title={`Sort by ${text.toLowerCase()}`}
      >
        {text}
        <span className={styles.sortArrow} aria-hidden>
          {dir === "asc" ? "▲" : dir === "desc" ? "▼" : "↕"}
        </span>
      </button>
    );
  };

  return (
    <div className={styles.list}>
      <div className={styles.cols}>
        <span className={styles.colName}>
          {sortBtn("name", "Name")}
          {state.status === "ready" && <span className={styles.count}>{list.length.toLocaleString()}</span>}
        </span>
        <span className={styles.colNum}>
          {sortBtn("price", "Last")}
        </span>
        <span className={styles.colNum}>{sortBtn("change", "Chg %")}</span>
      </div>
      <div ref={scroller} className={styles.scroller} onScroll={onScroll} aria-busy={state.status === "loading" || undefined}>
        {state.status === "loading" &&
          Array.from({ length: 10 }, (_, i) => (
            <div key={i} className={styles.skelRow} aria-hidden>
              <span className="skeleton skeleton-text" style={{ width: 90 }} />
              <span className="skeleton skeleton-text" style={{ width: 56 }} />
            </div>
          ))}
        {state.status === "error" && regionUnavailable(cat, state.httpStatus) !== null && (
          <div className="empty-state" role="status">
            {regionUnavailable(cat, state.httpStatus)}
          </div>
        )}
        {state.status === "error" && regionUnavailable(cat, state.httpStatus) == null && (
          <div className="empty-state">
            Couldn&apos;t load {label.split(":")[0].toLowerCase()}: {state.error}
            <button type="button" className="btn small" onClick={() => setAttempt((a) => a + 1)}>
              Try again
            </button>
          </div>
        )}
        {state.status === "ready" && list.length === 0 && (
          <div className="empty-state">
            {query.trim() ? `No markets match “${query.trim()}”` : chip === "gainers" ? "No rising markets with a known change yet" : chip === "losers" ? "No falling markets with a known change yet" : "Nothing listed here"}
          </div>
        )}
        {list.length > 0 && (
          <div role="list" aria-label={label} className={styles.track} style={{ height: list.length * rowH }}>
            {slice.map((r, k) => {
              const i = start + k;
              const q = quotes.get(r.symbol);
              const watched = ws.watchlist.includes(r.symbol);
              const dir = q?.changePct == null ? "" : q.changePct >= 0 ? "up" : "down";
              const na = !q && refused && isIndianSymbol(r.symbol);
              return (
                <div
                  key={r.symbol}
                  role="listitem"
                  aria-setsize={list.length}
                  aria-posinset={i + 1}
                  className={`${styles.row} ${r.symbol === active ? styles.rowOn : ""}`}
                  style={{ transform: `translateY(${i * rowH}px)`, height: rowH }}
                >
                  <button
                    type="button"
                    className={`${styles.star} ${watched ? styles.starOn : ""}`}
                    aria-pressed={watched}
                    aria-label={`${watched ? "Remove" : "Add"} ${r.code} ${watched ? "from" : "to"} watchlist`}
                    title={watched ? "Remove from watchlist" : "Add to watchlist"}
                    onClick={() => ws.toggleWatch(r.symbol)}
                  >
                    {watched ? "★" : "☆"}
                  </button>
                  <button type="button" className={styles.main} aria-current={r.symbol === active ? "true" : undefined} onClick={() => onSelect(r.symbol)} title={r.name ? `${r.code} · ${r.name}` : r.code}>
                    <span className={styles.names}>
                      <span className={styles.code}>
                        {r.code}
                        {r.quote && <small>/{r.quote}</small>}
                      </span>
                      {r.name && <span className={styles.name}>{r.name}</span>}
                    </span>
                    <span className={`${styles.price} num`} title={na ? INDIA_UNAVAILABLE : undefined}>
                      {q ? formatPrice(q.price) : "—"}
                    </span>
                    <span className={`${styles.chg} num ${dir ? styles[dir] : ""}`}>{changeText(q?.changePct)}</span>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {(refused || pending) && (
        <p className={styles.note}>
          {refused ? (
            <>
              {INDIA_UNAVAILABLE}.
              {auth.status === "anonymous" && (
                <button type="button" className="link-btn" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn)}>
                  Sign in
                </button>
              )}
            </>
          ) : (
            "A dash in Chg % fills in once the previous close has loaded."
          )}
        </p>
      )}
    </div>
  );
}
