"use client";

import { useEffect, useState } from "react";
import { fetchKlines, fetchTickers } from "@/lib/api";
import { runBacktest, type BacktestStats } from "@/lib/backtest";
import { formatPct, formatPrice } from "@/lib/format";
import { loadJson, saveJson } from "@/lib/storage";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { AiIcon } from "./icons";
import { describeParams, strategyLabel, toBacktestSettings, type AlertProposal, type StrategySpec } from "./spec";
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
    // add() derives the direction from the reference price; pick one that keeps the proposed side.
    ws.alerts.add(data.symbol, data.price, data.direction === "above" ? data.price : Number.POSITIVE_INFINITY);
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
          <button className="btn small primary" onClick={create}>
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
            <AiIcon name="check" size={14} /> Alert created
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
        {state === "pending" && (
          <button className="btn small primary" onClick={save}>
            Save
          </button>
        )}
        <button className="btn small" onClick={copy} aria-label="Copy strategy JSON">
          <AiIcon name={copied ? "check" : "copy"} size={14} /> {copied ? "Copied" : "JSON"}
        </button>
        {state === "pending" && (
          <button className="btn small" onClick={() => onState("dismissed")}>
            Dismiss
          </button>
        )}
      </div>
      {state === "accepted" && (
        <span className={styles.done}>
          <AiIcon name="check" size={14} /> Saved to your strategies
        </span>
      )}
      {state === "dismissed" && <span className={styles.dismissed}>Dismissed</span>}
    </section>
  );
}
