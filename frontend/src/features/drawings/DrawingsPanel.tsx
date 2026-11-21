"use client";

import { toggleHidden, useCanvasModes } from "@/lib/canvasModes";
import { useWorkspace } from "@/lib/workspace";
import { cellFor, useCellUi } from "./cell";
import { ToolIcon, UiIcon } from "./icons";
import type { Drawing } from "./model";
import { commitDrawings, removeDrawing, updateDrawing, useDrawings } from "./store";
import { resolveKeymap } from "./shortcuts";
import { drawingName, shortcutLabel, styleOf } from "./tools";
import styles from "./drawings.module.css";

/** Count of drawings on the focused symbol (sidebar tab badge). */
export function DrawingsBadge() {
  const { present } = useDrawings();
  const { symbol } = useWorkspace();
  return <span className="count">{present[symbol]?.length ?? 0}</span>;
}

/** Object list of the focused symbol's drawings: select, show/hide, lock, delete. */
export default function DrawingsPanel() {
  const { ready, dropped, present, prefs } = useDrawings();
  const keymap = resolveKeymap(prefs.keymap);
  const trendKey = shortcutLabel(keymap.trend);
  const fibKey = shortcutLabel(keymap.fib);
  const modes = useCanvasModes();
  const ws = useWorkspace();
  const cell = ws.chart ? cellFor(ws.chart.chart) : null;
  const { selected } = useCellUi(cell);
  const list = present[ws.symbol] ?? [];
  const anyHidden = list.some((d) => d.hidden);

  const toggle = (d: Drawing, key: "hidden" | "locked") => updateDrawing(ws.symbol, d.id, { [key]: d[key] ? undefined : true });
  const showAll = () => commitDrawings(ws.symbol, list.map(({ hidden: _hidden, ...d }) => d));

  return (
    <div className={styles.panel} data-panel="drawings">
      <div className={styles.panelHead}>
        <span className={styles.panelTitle}>Drawings on {ws.symbol}</span>
        {anyHidden && (
          <button className="btn small" onClick={showAll}>
            Show all
          </button>
        )}
      </div>
      {dropped > 0 && (
        <p className={styles.notice} role="alert">
          {dropped} saved drawing{dropped === 1 ? "" : "s"} could not be read and {dropped === 1 ? "was" : "were"} skipped.
        </p>
      )}
      {modes.hidden.drawings && list.length > 0 && (
        <p className={styles.notice} role="status">
          Drawings are hidden on every chart.{" "}
          <button className="btn small" onClick={() => toggleHidden("drawings")}>
            Show drawings
          </button>
        </p>
      )}
      {!ready ? (
        <div aria-busy="true" aria-label="Loading drawings">
          {[0, 1, 2].map((i) => (
            <div key={i} className={`skeleton ${styles.skeletonRow}`} />
          ))}
        </div>
      ) : list.length === 0 ? (
        <div className="empty-state">
          No drawings on {ws.symbol} yet. Pick a tool in the left rail and click the chart
          {trendKey || fibKey ? `, or focus the chart and press ${[trendKey && `${trendKey} for a trend line`, fibKey && `${fibKey} for a Fib`].filter(Boolean).join(" or ")}` : ""}.
          Press ? for every key.
        </div>
      ) : (
        <ul className={styles.list} aria-label={`Drawings on ${ws.symbol}`}>
          {[...list].reverse().map((d) => (
            <li key={d.id} className={`${styles.row} ${d.id === selected ? styles.selected : ""}`}>
              <button
                className={`${styles.rowMain} ${d.hidden ? styles.rowMuted : ""}`}
                aria-current={d.id === selected}
                disabled={!cell}
                title={d.hidden ? "Hidden: show it to select it on the chart" : "Select on the chart"}
                onClick={() => {
                  if (d.hidden) toggle(d, "hidden");
                  cell?.select(d.id);
                }}
              >
                <ToolIcon tool={d.type} size={16} />
                <span className={styles.swatchDot} style={{ background: styleOf(d).color }} aria-hidden />
                <span className={styles.rowLabel}>{drawingName(d)}</span>
                {d.source === "ai" && (
                  <span className="badge" title="Added from an AI analyst proposal">
                    AI
                  </span>
                )}
              </button>
              <span className={styles.rowActions}>
                <button className="icon-btn ghost small" aria-label={d.hidden ? "Show" : "Hide"} title={d.hidden ? "Show" : "Hide"} aria-pressed={!!d.hidden} onClick={() => toggle(d, "hidden")}>
                  <UiIcon name={d.hidden ? "eyeOff" : "eye"} size={15} />
                </button>
                <button className="icon-btn ghost small" aria-label={d.locked ? "Unlock" : "Lock"} title={d.locked ? "Unlock" : "Lock"} aria-pressed={!!d.locked} onClick={() => toggle(d, "locked")}>
                  <UiIcon name={d.locked ? "lock" : "unlock"} size={15} />
                </button>
                <button
                  className="icon-btn ghost small"
                  aria-label={`Delete ${drawingName(d)}`}
                  title={d.locked ? "Unlock to delete" : "Delete"}
                  disabled={d.locked}
                  onClick={() => removeDrawing(ws.symbol, d.id)}
                >
                  <UiIcon name="trash" size={15} />
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
