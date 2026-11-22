"use client";

import { useEffect, useId, useState } from "react";
import { addDrawings, clearGhost, removeDrawings, showGhost, useDrawings } from "@/features/drawings/store";
import { fetchKlines, fetchTickers } from "@/lib/api";
import { runBacktest, type BacktestStats } from "@/lib/backtest";
import { formatPct, formatPrice } from "@/lib/format";
import { loadJson, saveJson } from "@/lib/storage";
import { openInStrategyLab } from "@/features/strategy-lab/store";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { Icon } from "@/components/shell/Icon";
import { KIND_LABELS, pricesOf, proposalDrawings } from "./drawingProposal";
import { describeParams, strategyLabel, toBacktestSettings, type AlertProposal, type DrawingProposal, type StrategySpec } from "./spec";
import type { ProposalItem } from "./useCopilot";
import styles from "./ai.module.css";

/** Strategies saved from the copilot (cloud-synced like every tradeview:* key). */
export const SAVED_STRATEGIES_KEY = "tradeview:ai-strategies";
const PREVIEW_BARS = 1000;

type CardState = ProposalItem["state"];

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className={styles.fact}>
      <span>{label}</span>
      <b className="num">{value}</b>
    </div>
  );
}

export function AlertCard({ data, state, onState }: { data: AlertProposal; state: CardState; onState: (s: CardState) => void }) {
  const ws = useWorkspace();
  /** undefined while loading, null when unavailable. */
  const [last, setLast] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    let live = true;
    fetchTickers([data.symbol])
      .then((t) => live && setLast(t[0]?.price ?? null))
      .catch(() => live && setLast(null));
    return () => {
      live = false;
    };
  }, [data.symbol]);

  const crossed = last != null && (data.direction === "above" ? last >= data.price : last <= data.price);
  const distance = last ? ((data.price - last) / last) * 100 : null;

  const create = () => {
    // The proposed side is passed as is; the live price only matters for the "would fire now" note.
    void ws.alerts.add(data.symbol, data.price, last ?? data.price, { direction: data.direction });
    ws.notify({ kind: "fill", title: "Alert created", body: `${data.symbol} ${data.direction} ${formatPrice(data.price)}` });
    onState("accepted");
  };

  return (
    <section className={styles.card} aria-label={`Proposed alert for ${data.symbol}`}>
      <div className={styles.cardHead}>
        <span className={styles.cardKind}>Alert</span>
        <span className={styles.cardTitle}>
          {data.symbol} {data.direction === "above" ? "rises to" : "falls to"} <span className="num">{formatPrice(data.price)}</span>
        </span>
      </div>
      {data.note && <p className={styles.cardNote}>{data.note}</p>}
      <div className={styles.facts}>
        <Fact label="Last price" value={last === undefined ? "…" : last === null ? "Unavailable" : formatPrice(last)} />
        <Fact label="Distance" value={distance == null ? "—" : formatPct(distance)} />
      </div>
      {crossed && <p className={styles.warn}>Price is already {data.direction} this level, so the alert would fire right away.</p>}
      {state === "pending" && (
        <div className={styles.actions}>
          <button className={`btn small ${styles.confirm}`} onClick={create}>
            Create alert
          </button>
          <button className="btn small" onClick={() => onState("dismissed")}>
            Dismiss
          </button>
        </div>
      )}
      {state === "accepted" && (
        <div className={styles.actions}>
          <span className={styles.done}>
            <Icon name="check" size={14} /> Alert created
          </span>
          <button className="link-btn" onClick={() => ws.openSidebarTab("alerts")}>
            View alerts
          </button>
        </div>
      )}
      {state === "dismissed" && <span className={styles.dismissed}>Dismissed</span>}
    </section>
  );
}

type Preview = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string } | { kind: "done"; stats: BacktestStats; bars: number; label: string };

export function StrategyCard({ spec, state, onState }: { spec: StrategySpec; state: CardState; onState: (s: CardState) => void }) {
  const ws = useWorkspace();
  const [preview, setPreview] = useState<Preview>({ kind: "idle" });
  const [copied, setCopied] = useState(false);
  const target = `${ws.symbol} ${intervalLabel(ws.interval)}`;

  const backtest = async () => {
    setPreview({ kind: "loading" });
    try {
      const candles = await fetchKlines(ws.symbol, ws.interval, { limit: PREVIEW_BARS });
      if (candles.length < 50) throw new Error("Not enough history for this pair and timeframe.");
      const { stats } = runBacktest(candles, { ...toBacktestSettings(spec), bars: PREVIEW_BARS });
      setPreview({ kind: "done", stats, bars: candles.length, label: target });
    } catch (err) {
      setPreview({ kind: "error", message: err instanceof Error ? err.message : "Backtest failed" });
    }
  };

  const save = () => {
    const saved = loadJson<StrategySpec[]>(SAVED_STRATEGIES_KEY, []).filter((s) => s.name !== spec.name);
    saveJson(SAVED_STRATEGIES_KEY, [...saved, spec]);
    ws.notify({ kind: "fill", title: "Strategy saved", body: spec.name });
    onState("accepted");
  };

  const openInLab = () => {
    if (openInStrategyLab(spec, ws.openDockTab)) {
      onState("accepted");
    } else {
      ws.notify({ kind: "error", title: "Couldn't open in Strategy Lab", body: "This proposal isn't a valid strategy." });
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(spec, null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      ws.notify({ kind: "error", title: "Couldn't copy", body: "Clipboard access was blocked." });
    }
  };

  const pf = (s: BacktestStats) => (Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : "∞");

  return (
    <section className={styles.card} aria-label={`Proposed strategy ${spec.name}`}>
      <div className={styles.cardHead}>
        <span className={styles.cardKind}>Strategy</span>
        <span className={styles.cardTitle}>{spec.name}</span>
      </div>
      {spec.description && <p className={styles.cardNote}>{spec.description}</p>}
      <div className={styles.facts}>
        <Fact label={strategyLabel(spec.strategy)} value={describeParams(spec)} />
        <Fact label="Direction" value={spec.direction === "both" ? "Long & short" : "Long only"} />
        <Fact label="Size / fee" value={`${spec.sizePct}% · ${spec.feePct}%`} />
        <Fact label="Stop / take" value={`${spec.stopPct ? `${spec.stopPct}%` : "off"} · ${spec.takePct ? `${spec.takePct}%` : "off"}`} />
      </div>

      {preview.kind === "loading" && <span className="skeleton skeleton-text" style={{ width: "70%" }} aria-label="Running backtest" />}
      {preview.kind === "error" && <p className={styles.warn}>{preview.message}</p>}
      {preview.kind === "done" && (
        <>
          <div className={styles.facts} aria-label={`Backtest on ${preview.label}`}>
            <Fact label="Net profit" value={formatPct(preview.stats.netProfitPct)} />
            <Fact label="Buy & hold" value={formatPct(preview.stats.buyHoldPct)} />
            <Fact label="Trades · win" value={`${preview.stats.trades} · ${formatPct(preview.stats.winRate, false)}`} />
            <Fact label="Max DD · PF" value={`${formatPct(-preview.stats.maxDrawdownPct)} · ${pf(preview.stats)}`} />
          </div>
          <p className={styles.cardNote}>
            {preview.bars.toLocaleString()} bars of {preview.label}, 10,000 capital, fees included. Past results don&apos;t predict future ones.
          </p>
        </>
      )}

      <div className={styles.actions}>
        <button className="btn small" onClick={backtest} disabled={preview.kind === "loading"}>
          {preview.kind === "done" ? "Re-run" : `Backtest on ${target}`}
        </button>
        <button className={`btn small ${styles.confirm}`} onClick={openInLab}>
          Open in Strategy Lab
        </button>
        {state === "pending" && (
          <button className="btn small" onClick={save}>
            Save
          </button>
        )}
        <button className="btn small" onClick={copy} aria-label="Copy strategy JSON">
          <Icon name={copied ? "check" : "copy"} size={14} /> {copied ? "Copied" : "JSON"}
        </button>
        {state === "pending" && (
          <button className="btn small" onClick={() => onState("dismissed")}>
            Dismiss
          </button>
        )}
      </div>
      {state === "accepted" && (
        <span className={styles.done}>
          <Icon name="check" size={14} /> Saved to your strategies (also listed in Strategy Lab)
        </span>
      )}
      {state === "dismissed" && <span className={styles.dismissed}>Dismissed</span>}
    </section>
  );
}

/**
 * Lines and zones the analyst suggests (ai-15). "Preview" paints them translucent and dashed on the
 * chart; "Apply" adds them to the symbol's drawings as one undoable step, tagged AI in the
 * Drawings list; "Discard" drops the card. Nothing is drawn until the user applies.
 */
export function DrawingsCard({ data, state, onState }: { data: DrawingProposal; state: CardState; onState: (s: CardState) => void }) {
  const ws = useWorkspace();
  const key = `ai-${useId().replace(/[^\w-]/g, "")}`;
  const { ghost } = useDrawings();
  const previewing = ghost?.key === key;
  /** Ids of the drawings this card added (for "Remove from chart"); lost on reload, when undo or the Drawings list remain. */
  const [added, setAdded] = useState<string[]>([]);
  const elsewhere = ws.symbol !== data.symbol;

  // The preview never outlives the card or its pending state.
  useEffect(() => () => clearGhost(key), [key]);
  useEffect(() => {
    if (state !== "pending") clearGhost(key);
  }, [state, key]);

  const togglePreview = () => {
    if (previewing) return clearGhost(key);
    if (elsewhere) ws.setSymbol(data.symbol);
    showGhost(data.symbol, key, proposalDrawings(data, key));
  };

  const apply = () => {
    clearGhost(key);
    setAdded(addDrawings(data.symbol, proposalDrawings(data, key)));
    ws.notify({ kind: "fill", title: "Drawings added", body: `${data.drawings.length} on ${data.symbol}. Ctrl+Z on the chart undoes it.` });
    onState("accepted");
  };

  const removeAdded = () => {
    const n = removeDrawings(data.symbol, added);
    setAdded([]);
    ws.notify({ kind: "fill", title: "Drawings removed", body: n ? `${n} removed from ${data.symbol}.` : "They were already gone." });
  };

  return (
    <section className={styles.card} aria-label={`Proposed drawings: ${data.title}`}>
      <div className={styles.cardHead}>
        <span className={styles.cardKind}>Drawings</span>
        <span className={styles.cardTitle}>{data.title}</span>
      </div>
      {data.note && <p className={styles.cardNote}>{data.note}</p>}
      <div className={styles.facts} role="list" aria-label="Proposed drawings">
        {data.drawings.map((d, i) => (
          <div key={i} role="listitem" className={styles.fact}>
            <span>{d.label ? `${KIND_LABELS[d.kind]}: ${d.label}` : KIND_LABELS[d.kind]}</span>
            <b className="num">{pricesOf(d).map((p) => formatPrice(p)).join(" – ")}</b>
          </div>
        ))}
      </div>
      {elsewhere && state === "pending" && <p className={styles.cardNote}>For {data.symbol}; Preview switches the focused chart to it.</p>}
      {state === "pending" && (
        <div className={styles.actions}>
          <button className="btn small" aria-pressed={previewing} onClick={togglePreview}>
            {previewing ? "Hide preview" : "Preview on chart"}
          </button>
          <button className={`btn small ${styles.confirm}`} onClick={apply}>
            Apply
          </button>
          <button className="btn small" onClick={() => onState("dismissed")}>
            Discard
          </button>
        </div>
      )}
      {state === "accepted" && (
        <div className={styles.actions}>
          <span className={styles.done}>
            <Icon name="check" size={14} /> Added to {data.symbol}, tagged AI
          </span>
          {added.length > 0 && (
            <button className="link-btn" onClick={removeAdded}>
              Remove from chart
            </button>
          )}
          <button className="link-btn" onClick={() => ws.openSidebarTab("drawings")}>
            View drawings
          </button>
        </div>
      )}
      {state === "dismissed" && <span className={styles.dismissed}>Discarded</span>}
    </section>
  );
}
