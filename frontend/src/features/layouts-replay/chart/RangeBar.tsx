"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import type { Time } from "lightweight-charts";
import { useChartInstance, type ChartInstance } from "@/lib/chartPluginHost";
import { formatTime } from "@/lib/format";
import { timezoneOf } from "@/lib/markets";
import { intervalLabel, type Interval } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { chartKeysBlocked } from "../../drawings/coords";
import { actionFor, resolveKeymap } from "../../drawings/shortcuts";
import { getDrawingsState } from "../../drawings/store";
import { shortcutLabel } from "../../drawings/tools";
import { useRewindKeys } from "../replay/ReplayControls";
import { parseClock, parseDay } from "../replay/start";
import { FIcon } from "../icons";
import { useDismiss } from "../ui";
import { formatGoTo, gotoDraftBad, intervalForSpan, parseGoTo, parseRange, timeStep } from "./goto";
import { RANGES, RANGE_LABELS, barAtOrBefore, intervalToReach, rangeInterval, rangeStart, rangeTip, type RangeKey } from "./time";
import { popView, recordView, subscribeViews, viewDepth, viewKey, type ViewEntry } from "./viewHistory";

/** Where the view should end up once enough history is loaded. */
type Target =
  | { interval: Interval; range: RangeKey; from: number }
  | { interval: Interval; date: number }
  | { interval: Interval; span: { from: number; to: number } };

/** Pages of scroll-back history to wait for before giving up on reaching a target. */
const MAX_PAGES = 8;
/** If no older page arrives in this long, the symbol's history is exhausted. */
const SETTLE_MS = 2500;
/** Bars to keep either side of a go-to-date target. */
const DATE_SPAN = 60;
/** Most bars go-to-date will scroll back through before picking a coarser timeframe. */
const MAX_DATE_BARS = 5000;
/** How long the go-to marker stays (it fades over this time). */
export const MARKER_MS = 3000;

const nowSec = () => Math.floor(Date.now() / 1000);
const want = (t: Target) => ("range" in t ? t.from : "date" in t ? t.date : t.span.from);

/** Loads older history until the target is covered, then frames it. `onDone` gets a note and, for a date, the bar it landed on. */
function useHistoryTarget(cell: ChartInstance | null, onDone: (msg: string | null, landed?: number) => void) {
  const [target, setTarget] = useState<Target | null>(null);
  const pages = useRef(0);
  const cellRef = useRef(cell);
  cellRef.current = cell;
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  const interval = cell?.interval;
  const dataVersion = cell?.dataVersion;
  useEffect(() => {
    const c = cellRef.current;
    if (!target || !c || c.interval !== target.interval) return;
    const list = c.candles();
    if (list.length === 0) return;
    const ts = c.chart.timeScale();

    const finish = () => {
      const bars = cellRef.current?.candles() ?? list;
      setTarget(null);
      pages.current = 0;
      if (bars.length === 0) return;
      if ("range" in target) {
        if (target.range === "All") ts.fitContent();
        else ts.setVisibleLogicalRange({ from: Math.max(0, barAtOrBefore(bars, target.from) + 1), to: bars.length - 1 + 6 });
        doneRef.current(null);
        return;
      }
      if ("span" in target) {
        const a = Math.max(0, barAtOrBefore(bars, target.span.from));
        const b = Math.max(a + 1, barAtOrBefore(bars, target.span.to));
        ts.setVisibleLogicalRange({ from: a, to: b });
        doneRef.current(target.span.from < bars[0].time ? `History starts on ${new Date(bars[0].time * 1000).toISOString().slice(0, 10)}` : null);
        return;
      }
      if (target.date < bars[0].time) {
        ts.setVisibleLogicalRange({ from: 0, to: DATE_SPAN * 2 });
        doneRef.current(`History starts on ${new Date(bars[0].time * 1000).toISOString().slice(0, 10)}`, bars[0].time);
        return;
      }
      const i = barAtOrBefore(bars, target.date);
      if (i >= bars.length - 1) ts.scrollToRealTime();
      else ts.setVisibleLogicalRange({ from: i - DATE_SPAN, to: i + DATE_SPAN });
      doneRef.current(null, bars[i].time);
    };

    const covered = list[0].time <= want(target) && !("range" in target && target.range === "All");
    if (covered || pages.current >= MAX_PAGES) {
      finish();
      return;
    }
    // Showing the first loaded bar makes the chart fetch the page before it.
    pages.current++;
    ts.setVisibleLogicalRange({ from: 0, to: Math.min(list.length, 150) });
    const t = window.setTimeout(finish, SETTLE_MS);
    return () => window.clearTimeout(t);
  }, [target, interval, dataVersion]);

  return {
    busy: target != null,
    go(t: Target) {
      pages.current = 0;
      setTarget(t);
    },
  };
}

/** The view on screen, as a time span (unix seconds), or null before the chart has bars. */
function currentSpan(cell: ChartInstance): { from: number; to: number } | null {
  try {
    const r = cell.chart.timeScale().getVisibleRange();
    return r ? { from: r.from as number, to: r.to as number } : null;
  } catch {
    return null;
  }
}

/**
 * Date-range buttons (the active one lit, with the timeframe it shows), go-to by typed date or
 * offset, a from–to range, and undo of those view changes, for the focused chart.
 */
export default function RangeBar({ cellIndex }: { cellIndex: number }) {
  const cell = useChartInstance();
  const ws = useWorkspace();
  const [dateOpen, setDateOpen] = useState(false);
  const [active, setActive] = useState<{ range: RangeKey; interval: Interval } | null>(null);
  const [marker, setMarker] = useState<{ time: number; id: number } | null>(null);
  const ref = useDismiss(dateOpen, () => setDateOpen(false));
  const triggerRef = useRef<HTMLButtonElement>(null);
  const history = useHistoryTarget(cell, (msg, landed) => {
    if (msg) ws.notify({ kind: "alert", title: "Go to", body: msg });
    if (landed != null) setMarker({ time: landed, id: Date.now() });
  });
  const key = cell ? viewKey(cellIndex, cell.symbol) : "";
  const depth = useSyncExternalStore(
    subscribeViews,
    () => (key ? viewDepth(key) : 0),
    () => 0,
  );
  const { resolved: keymap } = useRewindKeys();
  const goKey = shortcutLabel(keymap.goTo);
  const backKey = shortcutLabel(keymap.viewBack);

  // --- View history: what each view change replaced -------------------------------------
  const cellRef = useRef(cell);
  cellRef.current = cell;
  /** Set while this bar changes the timeframe itself (its own entry is already recorded). */
  const ownSwitch = useRef(false);
  /** Last visible span per timeframe: a reload on a new timeframe must not overwrite the old one. */
  const spans = useRef(new Map<Interval, { from: number; to: number }>());
  const chart = cell?.chart;
  useEffect(() => {
    if (!chart) return;
    const ts = chart.timeScale();
    const on = () => {
      const c = cellRef.current;
      const s = c && currentSpan(c);
      if (c && s) spans.current.set(c.interval, s);
    };
    on();
    ts.subscribeVisibleTimeRangeChange(on);
    return () => {
      try {
        ts.unsubscribeVisibleTimeRangeChange(on);
      } catch {
        // chart already removed
      }
    };
  }, [chart]);

  const interval = cell?.interval;
  const prevInterval = useRef(interval);
  useEffect(() => {
    const prev = prevInterval.current;
    prevInterval.current = interval;
    if (!prev || !interval || prev === interval) return;
    if (active && active.interval !== interval) setActive(null);
    if (ownSwitch.current) {
      ownSwitch.current = false;
      return;
    }
    // A timeframe picked in the toolbar: undo brings the old one back with its view.
    const span = spans.current.get(prev);
    if (key && span) recordView(key, { interval: prev, ...span });
  }, [interval]); // only on a timeframe change; `active` and `key` are read as they are then

  // A pan or zoom by hand ends the lit range (it no longer describes the view).
  useEffect(() => {
    const el = chart?.chartElement();
    if (!el || !active) return;
    let start: { x: number; y: number } | null = null;
    const clear = () => setActive(null);
    const down = (e: PointerEvent) => {
      start = { x: e.clientX, y: e.clientY };
    };
    const move = (e: PointerEvent) => {
      if (start && e.buttons && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4) clear();
    };
    const up = () => {
      start = null;
    };
    el.addEventListener("wheel", clear, { passive: true });
    el.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      el.removeEventListener("wheel", clear);
      el.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [chart, active]);

  // Chart keys: go to (J) and back to the previous view (U) by default, rebindable in the sheet.
  const keysRef = useRef({ open: () => {}, back: () => {} });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || chartKeysBlocked(e.target)) return;
      const a = actionFor(e, resolveKeymap(getDrawingsState().prefs.keymap));
      if (a === "goTo") keysRef.current.open();
      else if (a === "viewBack") keysRef.current.back();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (!cell) return null;

  /** Saves the view on screen so the next change can be undone. */
  const remember = () => {
    const span = currentSpan(cell);
    if (key && span) recordView(key, { interval: cell.interval, ...span });
  };

  const switchTo = (iv: Interval, why?: string) => {
    if (iv === cell.interval) return;
    ownSwitch.current = true;
    ws.setInterval(iv);
    if (why) ws.notify({ kind: "fill", title: "Timeframe changed", body: why });
  };

  const pickRange = (range: RangeKey) => {
    const iv = rangeInterval(range, cell.interval, nowSec());
    remember();
    switchTo(iv);
    setActive({ range, interval: iv });
    history.go({ interval: iv, range, from: rangeStart(range, nowSec()) });
  };

  const goToTime = (at: number) => {
    const iv = intervalToReach(cell.interval, at, nowSec(), MAX_DATE_BARS);
    remember();
    switchTo(iv, `Switched to ${intervalLabel(iv)} to reach ${formatGoTo(at, iv)}.`);
    setActive(null);
    history.go({ interval: iv, date: at });
  };

  const goToSpan = (from: number, to: number) => {
    const iv = intervalForSpan(cell.interval, from, to, nowSec(), MAX_DATE_BARS);
    remember();
    switchTo(iv, `Showing ${intervalLabel(iv)} bars for this range.`);
    setActive(null);
    history.go({ interval: iv, span: { from, to } });
  };

  const back = () => {
    const entry: ViewEntry | null = key ? popView(key) : null;
    if (!entry) {
      ws.notify({ kind: "alert", title: "Nothing to undo", body: "Range, go-to and timeframe changes can be undone here." });
      return;
    }
    switchTo(entry.interval);
    setActive(null);
    history.go({ interval: entry.interval, span: { from: entry.from, to: entry.to } });
  };

  keysRef.current = {
    open: () => setDateOpen(true),
    back,
  };

  const now = nowSec();

  return (
    <div className="lr-range-root">
      <div className="lr-ranges" role="toolbar" aria-label="Date range" aria-busy={history.busy}>
        <div className="lr-range-list">
          {RANGES.map((r) => {
            const on = active?.range === r;
            return (
              <span key={r} className={`lr-range-item ${on ? "on" : ""}`}>
                <button className={`lr-range ${on ? "on" : ""}`} aria-pressed={on} onClick={() => pickRange(r)} title={rangeTip(r, cell.interval, now)} aria-label={RANGE_LABELS[r]}>
                  {r}
                </button>
                {on && (
                  <span className="lr-range-iv num" title={`Showing ${intervalLabel(active.interval)} bars`}>
                    {intervalLabel(active.interval)}
                  </span>
                )}
              </span>
            );
          })}
        </div>
        {depth > 0 && (
          <button
            className="lr-range icon"
            onClick={back}
            aria-label="Back to the previous view"
            aria-keyshortcuts={backKey || undefined}
            title={`Back to the previous view${backKey ? ` · ${backKey}` : ""}`}
          >
            <FIcon name="undo" size={15} />
          </button>
        )}
        <div className="lr-date" ref={ref}>
          <button
            ref={triggerRef}
            className={`lr-range icon ${dateOpen ? "on" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={dateOpen}
            aria-label="Go to a date or range"
            aria-keyshortcuts={goKey || undefined}
            title={`Go to a date or range${goKey ? ` · ${goKey}` : ""}`}
            onClick={() => setDateOpen((o) => !o)}
          >
            <FIcon name="calendar" size={15} />
          </button>
          {dateOpen && (
            <GoToPanel
              cell={cell}
              active={active?.range ?? null}
              onRange={(r) => {
                pickRange(r);
                setDateOpen(false);
              }}
              onDate={(at) => {
                goToTime(at);
                setDateOpen(false);
                triggerRef.current?.focus();
              }}
              onSpan={(from, to) => {
                goToSpan(from, to);
                setDateOpen(false);
                triggerRef.current?.focus();
              }}
              onClose={() => {
                setDateOpen(false);
                triggerRef.current?.focus();
              }}
            />
          )}
        </div>
        {active && <span className="lr-range-now num">{`${active.range} · ${intervalLabel(active.interval)}`}</span>}
        {history.busy && (
          <span className="lr-busy" aria-live="polite">
            Loading history…
          </span>
        )}
      </div>
      {marker && <TargetMarker key={marker.id} cell={cell} time={marker.time} onDone={() => setMarker(null)} />}
    </div>
  );
}

type Mode = "date" | "range";

/** Popover: typed date or offset (with a native picker), or a from–to range prefilled with the view. */
function GoToPanel({
  cell,
  active,
  onRange,
  onDate,
  onSpan,
  onClose,
}: {
  cell: ChartInstance;
  active: RangeKey | null;
  onRange: (r: RangeKey) => void;
  onDate: (at: number) => void;
  onSpan: (from: number, to: number) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<Mode>("date");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const span = currentSpan(cell);
  const [from, setFrom] = useState(() => (span ? formatGoTo(span.from, cell.interval) : ""));
  const [to, setTo] = useState(() => (span ? formatGoTo(span.to, cell.interval) : ""));
  const now = nowSec();
  const intraday = timeStep(cell.interval) < 86_400;
  const parsed = text.trim() ? parseGoTo(text, now) : null;

  // The native picker writes into the text field, so typed and picked dates are one value.
  const [pickDate, pickTime] = (parsed?.ok ? formatGoTo(parsed.time, cell.interval) : "").split(" ");
  // What the date and time fields hold while being typed (null: show the value the text field parsed to).
  const [dayText, setDayText] = useState<string | null>(null);
  const [timeText, setTimeText] = useState<string | null>(null);
  const dayDraftBad = dayText != null && dayText.trim() !== "" && parseDay(dayText) == null;
  const timeDraftBad = timeText != null && timeText.trim() !== "" && parseClock(timeText) == null;
  const draftBad = gotoDraftBad(dayText, timeText);
  const pick = (date: string, time: string) => {
    if (!date) return;
    setText(intraday && time ? `${date} ${time}` : date);
    setError(null);
  };

  const submitDate = (e: FormEvent) => {
    e.preventDefault();
    // An invalid draft must not submit the last valid target the text field still holds.
    if (draftBad) return setError("Fix the date and time fields, or clear them.");
    const r = parseGoTo(text, nowSec());
    if (!r.ok) return setError(r.error);
    onDate(r.time);
  };

  const submitRange = (e: FormEvent) => {
    e.preventDefault();
    const r = parseRange(from, to, nowSec());
    if (!r.ok) return setError(r.error);
    onSpan(r.from, r.to);
  };

  return (
    <div
      className="dropdown lr-date-pop"
      role="dialog"
      aria-label="Go to"
      onKeyDown={(e) => {
        // The popup's fields leave Escape to it (see useDismiss): close and hand focus back.
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onClose();
      }}
    >
      {/* Narrow cells hide the range buttons from the bar; they live here instead. */}
      <div className="lr-date-ranges" role="group" aria-label="Date range">
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            className={`lr-range ${active === r ? "on" : ""}`}
            aria-pressed={active === r}
            onClick={() => onRange(r)}
            aria-label={RANGE_LABELS[r]}
            title={rangeTip(r, cell.interval, now)}
          >
            {r}
          </button>
        ))}
      </div>
      <div className="seg lr-goto-mode" role="group" aria-label="Go to">
        {(["date", "range"] as const).map((m) => (
          <button
            key={m}
            type="button"
            className={mode === m ? "on" : ""}
            aria-pressed={mode === m}
            onClick={() => {
              setMode(m);
              setError(null);
            }}
          >
            {m === "date" ? "Date" : "Range"}
          </button>
        ))}
      </div>
      {mode === "date" ? (
        <form className="lr-goto" onSubmit={submitDate}>
          <label className="lr-sec-title" htmlFor="lr-goto-text">
            Date, time or offset (UTC)
          </label>
          <input
            id="lr-goto-text"
            className="input num"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setError(null);
            }}
            placeholder="2024-03-12 14:05 or -3d"
            autoFocus
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!!error}
            aria-describedby="lr-goto-help"
          />
          <div className="lr-row">
            <input
              className="input num"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              spellCheck={false}
              placeholder="YYYY-MM-DD"
              pattern="[0-9]{4}-[0-9]{1,2}-[0-9]{1,2}"
              value={dayText ?? pickDate ?? ""}
              onChange={(e) => {
                setDayText(e.target.value);
                const day = parseDay(e.target.value);
                if (day) pick(day, pickTime ?? "");
              }}
              onBlur={() => {
                // Keep an invalid draft on screen (and Go blocked) instead of snapping back to the last valid day.
                if (!dayDraftBad) setDayText(null);
              }}
              aria-invalid={dayDraftBad || undefined}
              aria-label="Pick a date (YYYY-MM-DD)"
            />
            {intraday && (
              <input
                className="input num"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                spellCheck={false}
                placeholder="HH:MM"
                pattern="([01]?[0-9]|2[0-3]):?[0-5][0-9]"
                value={timeText ?? pickTime ?? ""}
                onChange={(e) => {
                  setTimeText(e.target.value);
                  const clock = parseClock(e.target.value);
                  if (clock) pick(pickDate || new Date().toISOString().slice(0, 10), clock);
                }}
                onBlur={() => {
                  if (!timeDraftBad) setTimeText(null);
                }}
                aria-invalid={timeDraftBad || undefined}
                aria-label={`Pick a time (24-hour HH:MM, ${intervalLabel(cell.interval)} bars)`}
              />
            )}
          </div>
          <p id="lr-goto-help" className={`lr-note ${error ? "lr-error" : ""}`} aria-live="polite">
            {error ?? (parsed?.ok ? `Goes to the ${intervalLabel(cell.interval)} bar at ${formatGoTo(parsed.time, cell.interval)} UTC` : "Also: -12h, -2w, -6mo, yesterday")}
          </p>
          <button type="submit" className="btn small primary" disabled={!text.trim() || draftBad}>
            Go
          </button>
        </form>
      ) : (
        <form className="lr-goto" onSubmit={submitRange}>
          <span className="lr-sec-title">Show a range (UTC)</span>
          <label className="lr-goto-field">
            <span>From</span>
            <input
              className="input num"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
                setError(null);
              }}
              placeholder="2024-03-01 or -2w"
              autoFocus
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <label className="lr-goto-field">
            <span>To</span>
            <input
              className="input num"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
                setError(null);
              }}
              placeholder="Empty for now"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <p className={`lr-note ${error ? "lr-error" : ""}`} aria-live="polite">
            {error ?? "Filled with the range on screen. Offsets work here too."}
          </p>
          <button type="submit" className="btn small primary" disabled={!from.trim()}>
            Show range
          </button>
        </form>
      )}
    </div>
  );
}

/**
 * A short-lived line and time chip on the bar a go-to landed on. It is page markup, not canvas, so
 * screenshots never include it; it fades out over MARKER_MS.
 */
function TargetMarker({ cell, time, onDone }: { cell: ChartInstance; time: number; onDone: () => void }) {
  const [box, setBox] = useState<{ x: number; height: number } | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    const ts = cell.chart.timeScale();
    const place = () => {
      try {
        const x = ts.timeToCoordinate(time as Time);
        const height = cell.chart.chartElement().clientHeight - ts.height();
        setBox(x == null || x < 0 ? null : { x, height });
      } catch {
        setBox(null);
      }
    };
    place();
    ts.subscribeVisibleLogicalRangeChange(place);
    const t = window.setTimeout(() => doneRef.current(), MARKER_MS);
    return () => {
      window.clearTimeout(t);
      try {
        ts.unsubscribeVisibleLogicalRangeChange(place);
      } catch {
        // chart already removed
      }
    };
  }, [cell.chart, time]);

  if (!box) return null;
  return (
    <div className="lr-target" style={{ left: box.x, height: box.height }} aria-hidden>
      <span className="lr-target-chip num">{formatTime(time, timezoneOf(cell.symbol))}</span>
    </div>
  );
}
