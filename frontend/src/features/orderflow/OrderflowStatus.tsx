"use client";

import { isChartsOnly } from "@/lib/markets";
import { useChartInstance } from "@/lib/chartPluginHost";
import { footprintFeeds, heatmapFeeds } from "./feeds";
import { useOrderflowSettings } from "./settings";
import { footprintStatus, heatmapStatus, type LayerStatus } from "./status";
import { useFeed } from "./useFeed";

function Chip({ label, status, onRetry }: { label: string; status: LayerStatus; onRetry: () => void }) {
  return (
    <div className={`of-chip of-${status.tone}`}>
      {status.tone === "loading" && <span className="skeleton of-dot" aria-hidden />}
      <b>{label}</b>
      <span>{status.text}</span>
      {status.tone === "error" && (
        <button type="button" className="hint-btn" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

/**
 * Order-flow layer status over the focused chart: loading, empty and error
 * states for the heatmap and the trade-based layers, and how far back the
 * recorded trades go. Healthy layers stay quiet except for the coverage note.
 */
export default function OrderflowStatus() {
  const cell = useChartInstance();
  const s = useOrderflowSettings();
  // Indian (charts-only) markets: no order-flow layers, so nothing to report.
  const symbol = cell?.active && !isChartsOnly(cell.symbol) ? cell.symbol : null;
  const heatmap = useFeed(heatmapFeeds, s.heatmap ? symbol : null);
  const trades = useFeed(footprintFeeds, s.footprint !== "off" || s.bubbles ? symbol : null);
  if (!symbol) return null;

  const chips: { id: string; label: string; status: LayerStatus; retry: () => void }[] = [];
  if (heatmap) {
    const st = heatmapStatus(heatmap);
    if (st.tone !== "ok") chips.push({ id: "heatmap", label: "Heatmap", status: st, retry: () => void heatmap.reload() });
  }
  if (trades) {
    chips.push({ id: "trades", label: s.footprint !== "off" ? "Footprint" : "Large trades", status: footprintStatus(trades), retry: () => void trades.reload() });
  }
  if (chips.length === 0) return null;

  return (
    <div className="of-chips" role="status" aria-live="polite">
      {chips.map((c) => (
        <Chip key={c.id} label={c.label} status={c.status} onRetry={c.retry} />
      ))}
    </div>
  );
}
