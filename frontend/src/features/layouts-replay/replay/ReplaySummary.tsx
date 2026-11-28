"use client";

import { formatMoney, formatPct, formatSignedMoney, formatTime } from "@/lib/format";
import { timezoneOf } from "@/lib/markets";
import type { OverlayProps } from "@/lib/registry";
import { intervalLabel } from "@/lib/types";
import { Stat } from "../ui";
import type { ReplayResult } from "./store";

const W = 480;
const H = 96;

/** Equity over the replay, with the starting balance as a dashed baseline. */
function EquityCurve({ values, start, currency }: { values: number[]; start: number; currency: string }) {
  const lo = Math.min(start, ...values);
  const hi = Math.max(start, ...values);
  const span = hi - lo || 1;
  const y = (v: number) => H - 4 - ((v - lo) / span) * (H - 8);
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const up = values[values.length - 1] >= start;
  return (
    <svg className="lr-curve" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Equity from ${formatMoney(start)} to ${formatMoney(values[values.length - 1])} ${currency}`}>
      <line x1="0" x2={W} y1={y(start)} y2={y(start)} className="lr-curve-base" />
      <polyline points={pts} className={up ? "lr-curve-up" : "lr-curve-down"} />
    </svg>
  );
}

/** Max drawdown as shown: "−3.20%", and a plain "0.00%" (never "−0.00%") when nothing was lost. */
export function drawdownText(pct: number): string {
  const text = Math.abs(pct).toFixed(2);
  return Number(text) === 0 ? "0.00%" : `−${text}%`;
}

const isResult =(d: unknown): d is ReplayResult => !!d && typeof d === "object" && "stats" in d && "symbol" in d;

/** Results of a finished replay (opened on exit, or from the past replays list). */
export default function ReplaySummary({ data, close }: OverlayProps) {
  if (!isResult(data)) {
    return (
      <div className="empty-state">
        No replay results to show.{" "}
        <button className="link-btn" onClick={close}>
          Close
        </button>
      </div>
    );
  }
  const { stats: s } = data;
  const currency = data.currency ?? "USDT";
  const beat = s.returnPct - s.buyHoldPct;

  return (
    <div className="lr-summary">
      <p className="lr-summary-head">
        <b>
          {data.symbol} · {intervalLabel(data.interval)}
        </b>
        <span className="muted">
          {formatTime(data.from, timezoneOf(data.symbol))} → {formatTime(data.to, timezoneOf(data.symbol))} · {s.bars} bars
        </span>
      </p>
      <div className="lr-summary-hero">
        <span className={`lr-summary-ret num ${s.returnPct >= 0 ? "up" : "down"}`}>{formatPct(s.returnPct)}</span>
        <span className="muted">
          {formatSignedMoney(s.net)} {currency} · {beat >= 0 ? "beat" : "trailed"} buy &amp; hold ({formatPct(s.buyHoldPct)}) by {formatPct(Math.abs(beat), false)}
        </span>
      </div>
      {s.trades === 0 ? (
        <p className="tester-desc">No trades in this replay, so the balance stayed at the start.</p>
      ) : (
        Array.isArray(data.curve) && data.curve.length > 1 && <EquityCurve values={data.curve} start={s.startBalance} currency={currency} />
      )}
      <div className="stats">
        <Stat label="Trades" value={String(s.trades)} hint={`${s.wins} won · ${s.losses} lost`} />
        <Stat label="Win rate" value={Number.isFinite(s.winRate) ? `${s.winRate.toFixed(1)}%` : "--"} />
        <Stat label="Max drawdown" value={drawdownText(s.maxDrawdownPct)} tone={Number(Math.abs(s.maxDrawdownPct).toFixed(2)) > 0 ? -1 : 0} />
        <Stat label="Best trade" value={s.best != null ? formatSignedMoney(s.best) : "--"} tone={s.best ?? undefined} />
        <Stat label="Worst trade" value={s.worst != null ? formatSignedMoney(s.worst) : "--"} tone={s.worst ?? undefined} />
        <Stat label="Fees paid" value={formatMoney(s.fees)} />
        <Stat label="Start" value={formatMoney(s.startBalance)} />
        <Stat label="End equity" value={formatMoney(s.endEquity)} tone={s.endEquity - s.startBalance} />
      </div>
      <p className="tester-desc">Fills used replayed prices only (market orders at the bar close, no slippage). Results are kept in the Rewind tab.</p>
      <div className="lr-row lr-summary-actions">
        <button className="btn primary" onClick={close} autoFocus>
          Done
        </button>
      </div>
    </div>
  );
}
