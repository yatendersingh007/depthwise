"use client";

import { useEffect, useMemo, useState } from "react";
import { formatClock, formatPrice, formatQty } from "@/lib/format";
import { splitPair } from "@/lib/markets";
import type { Liquidation } from "@/lib/types";
import { describeError, fetchLiquidations, isAbort } from "./api";
import { ago, usd } from "./format";
import { setMarketsSettings, useMarketsSettings } from "./settings";
import { useLiquidationStream } from "./streams";
import { useNow } from "./useNow";
import styles from "./markets.module.css";

const KEEP = 300;
const SHOW = 60;
/** Width of the bubble timeline. */
const STRIP_MS = 15 * 60_000;
const MIN_OPTIONS = [0, 10_000, 100_000, 1_000_000];

/** Bubble diameter in px: grows with the log of the notional, 8–28px. */
const bubbleSize = (notional: number) => Math.round(Math.min(28, Math.max(8, 8 + 5 * Math.log10(Math.max(notional, 100) / 100))));

const sameLiq = (a: Liquidation, b: Liquidation) => a.time === b.time && a.symbol === b.symbol && a.qty === b.qty && a.side === b.side;

/**
 * Live forced liquidations on Binance USD-M: the whole market or one pair,
 * with a bubble timeline and a feed whose bubbles scale with the size.
 */
export default function LiquidationFeed({ symbol }: { symbol: string }) {
  const settings = useMarketsSettings();
  const [list, setList] = useState<Liquidation[]>([]);
  const [status, setStatus] = useState<{ loading: boolean; error: string | null }>({ loading: true, error: null });
  const now = useNow(5000);

  useEffect(() => {
    const ctrl = new AbortController();
    fetchLiquidations("ALL", KEEP, ctrl.signal)
      .then((recent) => {
        setList((cur) => [...cur, ...recent.filter((r) => !cur.some((c) => sameLiq(c, r)))].sort((a, b) => b.time - a.time).slice(0, KEEP));
        setStatus({ loading: false, error: null });
      })
      .catch((err) => !isAbort(err) && setStatus({ loading: false, error: describeError(err) }));
    return () => ctrl.abort();
  }, []);

  useLiquidationStream("ALL", (batch) => setList((cur) => [...[...batch].reverse(), ...cur].slice(0, KEEP)));

  const visible = useMemo(
    () => list.filter((l) => (settings.liqScope === "all" || l.symbol === symbol) && l.notional >= settings.liqMin),
    [list, settings.liqScope, settings.liqMin, symbol],
  );
  const totals = useMemo(() => {
    let long = 0;
    let short = 0;
    for (const l of visible) l.side === "long" ? (long += l.notional) : (short += l.notional);
    return { long, short };
  }, [visible]);

  return (
    <section className={styles.card} aria-label="Liquidations">
      <div className={styles.cardHead}>
        <span className={styles.label}>Liquidations</span>
        <label className="field">
          <span className="sr-only">Minimum size</span>
          <select className={styles.select} value={settings.liqMin} onChange={(e) => setMarketsSettings({ liqMin: Number(e.target.value) })}>
            {MIN_OPTIONS.map((v) => (
              <option key={v} value={v}>
                {v ? `≥ ${usd(v)}` : "All sizes"}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="seg" role="group" aria-label="Liquidation scope">
        <button className={settings.liqScope === "pair" ? "on" : ""} aria-pressed={settings.liqScope === "pair"} onClick={() => setMarketsSettings({ liqScope: "pair" })}>
          {splitPair(symbol).base} only
        </button>
        <button className={settings.liqScope === "all" ? "on" : ""} aria-pressed={settings.liqScope === "all"} onClick={() => setMarketsSettings({ liqScope: "all" })}>
          All markets
        </button>
      </div>

      {status.error && list.length === 0 ? (
        <div className="empty-state" role="alert">
          {status.error}
        </div>
      ) : status.loading && list.length === 0 ? (
        <div className={`skeleton ${styles.strip}`} aria-hidden />
      ) : (
        <>
          <BubbleStrip list={visible} now={now} />
          <div className={styles.row}>
            <span className="down">Longs {usd(totals.long)}</span>
            <span className="up">Shorts {usd(totals.short)}</span>
          </div>
          {visible.length === 0 ? (
            <div className="empty-state">
              No liquidations {settings.liqScope === "pair" ? `on ${symbol}` : ""} {settings.liqMin ? `of ${usd(settings.liqMin)} or more ` : ""}yet. Forced closes appear here live.
            </div>
          ) : (
            <ul className={styles.feed} aria-live="polite" aria-relevant="additions">
              {visible.slice(0, SHOW).map((l) => (
                <LiquidationRow key={`${l.time}-${l.symbol}-${l.qty}-${l.side}`} l={l} now={now} />
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

function LiquidationRow({ l, now }: { l: Liquidation; now: number }) {
  const size = bubbleSize(l.notional);
  const { base } = splitPair(l.symbol);
  return (
    <li className={styles.liq} title={`${formatQty(l.qty)} ${base} at ${formatPrice(l.price)}, ${formatClock(l.time)}`}>
      <span className={styles.bubbleCell} aria-hidden>
        <span className={`${styles.bubble} ${l.side === "long" ? styles.bubbleLong : styles.bubbleShort}`} style={{ width: size, height: size }} />
      </span>
      <span className={styles.liqMain}>
        <b>{base}</b>
        <small className={l.side === "long" ? "down" : "up"}>{l.side === "long" ? "Long liquidated ▼" : "Short liquidated ▲"}</small>
      </span>
      <span className={styles.liqSide}>
        {usd(l.notional)}
        <small>
          {formatPrice(l.price)} · {ago(l.time, now)}
        </small>
      </span>
    </li>
  );
}

/** Liquidations of the last 15 minutes on a time axis: longs above the line, shorts below. */
function BubbleStrip({ list, now }: { list: Liquidation[]; now: number }) {
  const W = 300;
  const H = 72;
  const recent = list.filter((l) => now - l.time <= STRIP_MS);
  return (
    <svg className={styles.strip} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${recent.length} liquidations in the last 15 minutes`}>
      <line className={styles.stripAxis} x1={0} x2={W} y1={H / 2} y2={H / 2} />
      <text className={styles.stripLabel} x={6} y={12}>
        LONGS
      </text>
      <text className={styles.stripLabel} x={6} y={H - 5}>
        SHORTS
      </text>
      {recent.map((l) => {
        const x = W - ((now - l.time) / STRIP_MS) * W;
        const r = bubbleSize(l.notional) / 2.4;
        const y = l.side === "long" ? H / 4 : (3 * H) / 4;
        return <circle key={`${l.time}-${l.symbol}-${l.qty}`} className={l.side === "long" ? styles.dotLong : styles.dotShort} cx={x} cy={y} r={r} strokeWidth={1} vectorEffect="non-scaling-stroke" />;
      })}
    </svg>
  );
}
