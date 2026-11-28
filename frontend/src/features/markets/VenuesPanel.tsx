"use client";

import { useState } from "react";
import MarketBadges from "@/components/MarketBadges";
import { formatPrice, formatQty } from "@/lib/format";
import { CHARTS_ONLY_NOTE, exchangeLabel, getVenues, isChartsOnly, qualify, splitPair, type ExchangeId, type MarketType } from "@/lib/markets";

/** Venues the server serves (from /api/markets/exchanges); cross-venue aggregates compare crypto venues only. */
const cryptoVenues = () => getVenues().filter((e) => e.assetClasses.includes("crypto"));
import { useWorkspace } from "@/lib/workspace";
import { fetchAggregateDepth, fetchAggregateVolume, type AggregateDepth, type AggregateLevel, type AggregateVolume } from "./api";
import { signedPct, usd } from "./format";
import { usePoll } from "./usePoll";
import styles from "./markets.module.css";

const COLOR: Record<ExchangeId, string> = { binance: styles.binance, bybit: styles.bybit, okx: styles.okx };
const LADDER = 10;

/** One asset across every enabled venue: 24h volume by venue and the merged order book. Development builds only (see index.tsx). */
export default function VenuesPanel() {
  const ws = useWorkspace();
  // Indian (charts-only) markets never feed cross-venue aggregates.
  if (isChartsOnly(ws.symbol)) {
    return (
      <div className={styles.panel}>
        <p className={styles.note} role="note" data-testid="venues-charts-only">
          {CHARTS_ONLY_NOTE}. Cross-venue volume and the merged book compare crypto venues only.
        </p>
      </div>
    );
  }
  return <Venues />;
}

function Venues() {
  const ws = useWorkspace();
  const { base, quote } = splitPair(ws.symbol);
  const [market, setMarket] = useState<MarketType>("spot");
  const volume = usePoll(`vol:${base}:${quote}`, (s) => fetchAggregateVolume(base, quote || "USDT", s), 30_000);
  const depth = usePoll(`depth:${base}:${quote}:${market}`, (s) => fetchAggregateDepth(base, quote || "USDT", market, LADDER, s), 2500);

  return (
    <div className={styles.panel}>
      <div className={styles.head}>
        <div className={styles.title}>
          <span>{base}</span>
          <small>across {cryptoVenues().map((e) => e.label).join(" · ")}</small>
        </div>
      </div>

      <section className={styles.card} aria-label="24 hour volume by venue">
        <div className={styles.cardHead}>
          <span className={styles.label}>24h volume</span>
          {volume.data && <span className={`${styles.mid} num`}>{usd(volume.data.total)}</span>}
        </div>
        {volume.loading && <div className={`skeleton ${styles.stack}`} style={{ height: 120 }} aria-hidden />}
        {!volume.loading && !volume.data && <ErrorState message={volume.error} onRetry={volume.retry} />}
        {volume.data && <VolumeBreakdown data={volume.data} onOpen={(id) => ws.setSymbol(id)} />}
      </section>

      <section className={styles.card} aria-label="Aggregated order book">
        <div className={styles.cardHead}>
          <span className={styles.label}>Aggregated book</span>
          <div className="seg" role="group" aria-label="Market">
            {(["spot", "perp"] as const).map((m) => (
              <button key={m} className={market === m ? "on" : ""} aria-pressed={market === m} onClick={() => setMarket(m)}>
                {m === "spot" ? "Spot" : "Perp"}
              </button>
            ))}
          </div>
        </div>
        {depth.loading && <div className="skeleton" style={{ height: 260, borderRadius: "var(--r-sm)" }} aria-hidden />}
        {!depth.loading && !depth.data && <ErrorState message={depth.error} onRetry={depth.retry} />}
        {depth.data && <Ladder data={depth.data} base={base} />}
      </section>
    </div>
  );
}

function ErrorState({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <>
      <div className="empty-state" role="alert">
        {message ?? "No data."}
      </div>
      <button className={`btn small ${styles.retry}`} onClick={onRetry}>
        Try again
      </button>
    </>
  );
}

function Legend() {
  return (
    <div className={styles.legend}>
      {cryptoVenues().map((e) => (
        <span key={e.id}>
          <i className={`${styles.swatch} ${COLOR[e.id]}`} aria-hidden />
          {e.label}
        </span>
      ))}
    </div>
  );
}

function VolumeBreakdown({ data, onOpen }: { data: AggregateVolume; onOpen: (id: string) => void }) {
  const listed = data.venues.filter((v) => v.quoteVolume > 0);
  if (data.total === 0) {
    const blocked = data.venues.find((v) => v.error?.regionBlocked);
    return <div className="empty-state">{blocked ? blocked.error!.error : `No venue lists ${data.base}/${data.quote}.`}</div>;
  }
  return (
    <>
      <div className={styles.row}>
        <span>
          Spot <b className="num">{usd(data.spot)}</b>
        </span>
        <span>
          Perp <b className="num">{usd(data.perp)}</b>
        </span>
      </div>
      <div className={styles.stack} role="img" aria-label={listed.map((v) => `${exchangeLabel(v.exchange)} ${v.market} ${(v.share * 100).toFixed(1)}%`).join(", ")}>
        {listed.map((v) => (
          <span key={`${v.exchange}${v.market}`} className={`${COLOR[v.exchange]} ${v.market === "perp" ? styles.perpSeg : ""}`} style={{ flexGrow: v.share }} />
        ))}
      </div>
      <Legend />
      <table className={styles.venueTable}>
        <thead>
          <tr>
            <th scope="col">Venue</th>
            <th scope="col">Price</th>
            <th scope="col">24h</th>
            <th scope="col">Share</th>
          </tr>
        </thead>
        <tbody>
          {data.venues.map((v) => {
            const id = qualify({ exchange: v.exchange, market: v.market, symbol: v.symbol });
            return (
              <tr key={id}>
                <td>
                  <button className="link-btn" onClick={() => onOpen(id)} title={`Open ${id} on the chart`} disabled={v.quoteVolume === 0}>
                    {exchangeLabel(v.exchange)}
                  </button>
                  <MarketBadges symbol={id} />
                </td>
                {v.quoteVolume > 0 ? (
                  <>
                    <td>{v.price != null ? formatPrice(v.price) : "--"}</td>
                    <td className={(v.changePct ?? 0) >= 0 ? "up" : "down"}>{v.changePct != null ? signedPct(v.changePct / 100) : "--"}</td>
                    <td title={usd(v.quoteVolume)}>{(v.share * 100).toFixed(1)}%</td>
                  </>
                ) : (
                  <td colSpan={3} className={styles.muted} title={v.error?.error}>
                    {v.error ? (v.error.regionBlocked ? "Blocked in this region" : "Unavailable") : "Not listed"}
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

function LevelBar({ level, max }: { level: AggregateLevel; max: number }) {
  return (
    <span className={styles.levelBar} style={{ width: `${Math.max(2, (level.qty / max) * 100)}%` }} aria-hidden>
      {cryptoVenues().map((e) => {
        const q = level.venues[e.id];
        return q ? <span key={e.id} className={COLOR[e.id]} style={{ flexGrow: q }} /> : null;
      })}
    </span>
  );
}

function Ladder({ data, base }: { data: AggregateDepth; base: string }) {
  const asks = data.asks.slice(0, LADDER);
  const bids = data.bids.slice(0, LADDER);
  const max = Math.max(...asks.map((l) => l.qty), ...bids.map((l) => l.qty), 1e-12);
  const live = data.sources.filter((s) => s.ok);
  if (live.length === 0) {
    const blocked = data.sources.find((s) => s.error?.regionBlocked);
    return <div className="empty-state">{blocked?.error?.error ?? `No order book for ${base} on any venue.`}</div>;
  }
  const spread = data.bestBid != null && data.bestAsk != null ? data.bestAsk - data.bestBid : null;
  const row = (l: AggregateLevel, side: "bid" | "ask") => (
    <div key={`${side}${l.price}`} className={styles.lrow} title={cryptoVenues().map((e) => `${e.label} ${formatQty(l.venues[e.id] ?? 0)}`).join(" · ")}>
      <span className={side === "ask" ? styles.askPrice : styles.bidPrice}>{formatPrice(l.price)}</span>
      <span>{formatQty(l.qty)}</span>
      <LevelBar level={l} max={max} />
    </div>
  );
  return (
    <>
      <div className={styles.ladder}>
        <div className={`${styles.lrow} ${styles.headRow}`}>
          <span>Price</span>
          <span>Size ({base})</span>
          <span>Venues</span>
        </div>
        {[...asks].reverse().map((l) => row(l, "ask"))}
        <div className={styles.spread}>
          <span>Step {formatPrice(data.step)}</span>
          {/* Venues quote independently, so the best bid can sit above another venue's best ask. */}
          <span>{spread == null ? "" : spread >= 0 ? `Best spread ${formatPrice(spread)}` : `Venues crossed by ${formatPrice(-spread)}`}</span>
        </div>
        {bids.map((l) => row(l, "bid"))}
      </div>
      <Legend />
      <div className={styles.sources}>
        {data.sources.map((s) => (
          <span key={s.exchange} className={`badge ${styles.source}`} title={s.error?.error ?? "Live"}>
            <i className={`${styles.swatch} ${s.ok ? styles.dotOk : styles.dotErr}`} aria-hidden />
            {exchangeLabel(s.exchange)} {s.ok ? "" : s.error?.regionBlocked ? "blocked" : "offline"}
          </span>
        ))}
      </div>
    </>
  );
}
