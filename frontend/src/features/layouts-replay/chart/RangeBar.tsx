"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useChartInstance, type ChartInstance } from "@/lib/chartPluginHost";
import { intervalLabel, type Interval } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { FIcon } from "../icons";
import { useDismiss } from "../ui";
import { RANGES, RANGE_INTERVAL, RANGE_LABELS, barAtOrBefore, intervalToReach, rangeStart, type RangeKey } from "./time";

/** Where the view should end up once enough history is loaded. */
type Target = { interval: Interval; range: RangeKey; from: number } | { interval: Interval; date: number };

/** Pages of scroll-back history to wait for before giving up on reaching a target. */
const MAX_PAGES = 8;
/** If no older page arrives in this long, the symbol's history is exhausted. */
const SETTLE_MS = 2500;
/** Bars to keep either side of a go-to-date target. */
const DATE_SPAN = 60;
/** Most bars go-to-date will scroll back through before picking a coarser timeframe. */
const MAX_DATE_BARS = 5000;

const nowSec = () => Math.floor(Date.now() / 1000);

/** Loads older history until the target is covered, then frames it. */
function useHistoryTarget(cell: ChartInstance | null, onDone: (msg: string | null) => void) {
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
    const want = "range" in target ? target.from : target.date;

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
      if (target.date < bars[0].time) {
        ts.setVisibleLogicalRange({ from: 0, to: DATE_SPAN * 2 });
        doneRef.current(`History starts on ${new Date(bars[0].time * 1000).toLocaleDateString()}`);
        return;
      }
      const i = barAtOrBefore(bars, target.date);
      if (i >= bars.length - 1) ts.scrollToRealTime();
      else ts.setVisibleLogicalRange({ from: i - DATE_SPAN, to: i + DATE_SPAN });
      doneRef.current(null);
    };

    const covered = list[0].time <= want && !("range" in target && target.range === "All");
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

/** Date-range quick buttons and go-to-date for the focused chart. */
export default function RangeBar() {
  const cell = useChartInstance();
  const ws = useWorkspace();
  const [dateOpen, setDateOpen] = useState(false);
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  const ref = useDismiss(dateOpen, () => setDateOpen(false));
  const history = useHistoryTarget(cell, (msg) => msg && ws.notify({ kind: "alert", title: "Go to date", body: msg }));
  if (!cell) return null;

  const pickRange = (range: RangeKey) => {
    const interval = RANGE_INTERVAL[range];
    if (interval !== cell.interval) ws.setInterval(interval);
    history.go({ interval, range, from: rangeStart(range, nowSec()) });
  };

  const goToDate = (e: FormEvent) => {
    e.preventDefault();
    if (!date) return;
    const at = Date.parse(`${date}T${time || "00:00"}:00Z`) / 1000;
    if (!Number.isFinite(at)) return;
    if (at > nowSec()) {
      ws.notify({ kind: "error", title: "Go to date", body: "Pick a date in the past." });
      return;
    }
    const interval = intervalToReach(cell.interval, at, nowSec(), MAX_DATE_BARS);
    if (interval !== cell.interval) {
      ws.setInterval(interval);
      ws.notify({ kind: "fill", title: "Timeframe changed", body: `Switched to ${intervalLabel(interval)} to reach ${date}.` });
    }
    history.go({ interval, date: at });
    setDateOpen(false);
  };

  return (
    <div className="lr-ranges" role="toolbar" aria-label="Date range" aria-busy={history.busy}>
      <div className="lr-range-list">
        {RANGES.map((r) => (
          <button key={r} className="lr-range" onClick={() => pickRange(r)} title={`${RANGE_LABELS[r]} (${intervalLabel(RANGE_INTERVAL[r])} bars)`} aria-label={RANGE_LABELS[r]}>
            {r}
          </button>
        ))}
      </div>
      <div className="lr-date" ref={ref}>
        <button
          className={`lr-range icon ${dateOpen ? "on" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={dateOpen}
          aria-label="Go to date"
          title="Go to date"
          onClick={() => setDateOpen((o) => !o)}
        >
          <FIcon name="calendar" size={15} />
        </button>
        {dateOpen && (
          <form className="dropdown lr-date-pop" onSubmit={goToDate} role="dialog" aria-label="Go to date">
            {/* Narrow cells hide the range buttons from the bar; they live here instead. */}
            <div className="lr-date-ranges" role="group" aria-label="Date range">
              {RANGES.map((r) => (
                <button
                  key={r}
                  type="button"
                  className="lr-range"
                  onClick={() => {
                    pickRange(r);
                    setDateOpen(false);
                  }}
                  aria-label={RANGE_LABELS[r]}
                >
                  {r}
                </button>
              ))}
            </div>
            <span className="lr-sec-title">Go to date (UTC)</span>
            <div className="lr-row">
              <input className="input" type="date" value={date} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setDate(e.target.value)} aria-label="Date" autoFocus required />
              <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Time (optional)" />
            </div>
            <button type="submit" className="btn small primary" disabled={!date}>
              Go to date
            </button>
          </form>
        )}
      </div>
      {history.busy && <span className="lr-busy" aria-live="polite">Loading history…</span>}
    </div>
  );
}
