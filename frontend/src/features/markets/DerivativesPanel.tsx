"use client";

import { CHARTS_ONLY_NOTE, isChartsOnly } from "@/lib/markets";
import { useState } from "react";
import MarketBadges from "@/components/MarketBadges";
import { formatPrice, formatQty } from "@/lib/format";
import { parseSymbol, perpSymbolOf, snapshotLabel, splitPair, utcClock } from "@/lib/markets";
import type { MarkInfo } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { fetchDerivSummary, fetchFunding, fetchOpenInterest, type DerivSummary, type FundingPoint, type RatioPoint } from "./api";
import { annualized, countdown, derivsFreshness, fundingPct, signedPct, usd } from "./format";
import CrossVenueCard from "@/features/markets-data/CrossVenueCard";
import LiquidationFeed from "./LiquidationFeed";
import { SignedBars, Sparkline } from "./MiniCharts";
import { setMarketsSettings, useMarketsSettings } from "./settings";
import { useMarkStream } from "./streams";
import { useNow } from "./useNow";
import { usePoll } from "./usePoll";
import styles from "./markets.module.css";

const HOUR = 3600_000;

/** Hours between the last two settlements (most perpetuals pay every 8h, some every 4h or 1h). */
function fundingInterval(history: FundingPoint[] | null): number {
  if (!history || history.length < 2) return 8;
  const h = Math.round((history[history.length - 1].time - history[history.length - 2].time) / HOUR);
  return h >= 1 && h <= 24 ? h : 8;
}

export default function DerivativesPanel() {
  const ws = useWorkspace();
  // Indian (charts-only) markets: no Binance perpetual stands behind them, and no aggregate may use them.
  if (isChartsOnly(ws.symbol)) {
    return (
      <div className={styles.panel}>
        <p className={styles.note} role="note" data-testid="derivs-charts-only">
          {CHARTS_ONLY_NOTE}. Funding, open interest and cross-venue figures cover crypto perpetuals only.
        </p>
      </div>
    );
  }
  return <Derivatives />;
}

function Derivatives() {
  const ws = useWorkspace();
  const perp = perpSymbolOf(ws.symbol);
  const venue = parseSymbol(ws.symbol);
  const { base, quote } = splitPair(perp);

  const summary = usePoll(`summary:${perp}`, (s) => fetchDerivSummary(perp, s), 15_000, perp);
  const funding = usePoll(summary.data ? `funding:${perp}` : null, (s) => fetchFunding(perp, 30, s), 5 * 60_000, perp);
  const oi = usePoll(summary.data ? `oi:${perp}` : null, (s) => fetchOpenInterest(perp, "1h", 48, s), 60_000, perp);

  // The mark stream refreshes price and funding between summary polls.
  const [mark, setMark] = useState<{ symbol: string; mark: MarkInfo; at: number } | null>(null);
  useMarkStream(summary.data ? perp : null, (m) => setMark({ symbol: perp, mark: m, at: Date.now() }));
  const live = summary.data && mark?.symbol === perp ? { ...summary.data, ...mark.mark } : summary.data;
  const now = useNow(5000);
  const fresh = derivsFreshness(summary.data?.asOf ?? summary.data?.time, mark?.symbol === perp ? mark.at : null, now);

  return (
    <div className={styles.panel}>
      <div className={styles.head}>
        <div className={styles.title}>
          <span>
            {base}/{quote}
          </span>
          <small>Perpetual · Binance USD-M</small>
        </div>
        {fresh?.kind === "live" && <MarketBadges symbol={perp} feed={{ feed: "live", delaySec: 0, asOf: fresh.asOf }} now={Math.max(now, fresh.asOf)} />}
        {fresh?.kind === "snapshot" && (
          <span className="badge badge-warn" title={`Not streaming. Values as of ${utcClock(fresh.asOf)}, refreshed every 15 seconds`}>
            {snapshotLabel(fresh.asOf)}
          </span>
        )}
      </div>
      {(venue.exchange !== "binance" || venue.market !== "perp") && (
        <p className={styles.note}>Funding, open interest and liquidations come from Binance USD-M, the deepest perpetual market for this pair.</p>
      )}

      {summary.loading && <SummarySkeleton />}
      {!summary.loading && !live && (
        <div className={styles.card} role="alert">
          <div className="empty-state">{summary.error ?? "No derivatives data."}</div>
          <button className={`btn small ${styles.retry}`} onClick={summary.retry}>
            Try again
          </button>
        </div>
      )}
      {live && (
        <>
          <FundingCard summary={live} history={funding.data} />
          <OpenInterestCard summary={live} base={base} history={oi.data?.map((p) => p.value) ?? []} />
          <CrossVenueCard base={base} />
          <RatioCard accounts={live.longShort} top={live.topTraders} />
          <ChartToggles />
        </>
      )}

      <LiquidationFeed symbol={perp} />
    </div>
  );
}

function SummarySkeleton() {
  return (
    <>
      {[96, 110, 70].map((h, i) => (
        <div key={i} className={`${styles.card} skeleton`} style={{ height: h }} aria-hidden />
      ))}
      <span className="sr-only" role="status">
        Loading derivatives data…
      </span>
    </>
  );
}

function FundingCard({ summary, history }: { summary: DerivSummary; history: FundingPoint[] | null }) {
  const now = useNow(1000);
  const interval = fundingInterval(history);
  const left = Math.max(0, summary.nextFundingTime - now);
  const elapsed = 1 - Math.min(1, left / (interval * HOUR));
  const r = 27;
  const circ = 2 * Math.PI * r;
  const rate = summary.fundingRate;
  const basis = summary.indexPrice ? (summary.markPrice - summary.indexPrice) / summary.indexPrice : 0;
  const rates = history?.map((p) => p.rate) ?? [];
  const avg = rates.length ? rates.reduce((a, b) => a + b, 0) / rates.length : null;

  return (
    <section className={styles.card} aria-label="Funding">
      <div className={styles.cardHead}>
        <span className={styles.label}>Funding rate</span>
        <span className="badge" title={`Paid every ${interval} hours`}>
          every {interval}h
        </span>
      </div>
      <div className={styles.funding}>
        <div className={styles.ring} role="timer" aria-label={`Next funding in ${countdown(summary.nextFundingTime, now)}`}>
          <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden>
            <circle className={styles.ringTrack} cx="32" cy="32" r={r} fill="none" strokeWidth="4" />
            <circle className={styles.ringFill} cx="32" cy="32" r={r} fill="none" strokeWidth="4" strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={circ * (1 - elapsed)} />
          </svg>
          <span className={styles.ringText}>{countdown(summary.nextFundingTime, now)}</span>
        </div>
        <div className={styles.fundingMain}>
          <span className={`${styles.big} ${rate >= 0 ? "up" : "down"}`}>{fundingPct(rate)}</span>
          <span className={styles.row}>
            <span>
              APR <b className="num">{signedPct(annualized(rate, interval))}</b>
            </span>
            <span title={rate >= 0 ? "Longs pay shorts" : "Shorts pay longs"}>{rate >= 0 ? "Longs pay" : "Shorts pay"}</span>
          </span>
        </div>
      </div>
      <div className={styles.grid2}>
        <div className={styles.kv}>
          <span className={styles.label}>Mark</span>
          <b>{formatPrice(summary.markPrice)}</b>
        </div>
        <div className={styles.kv}>
          <span className={styles.label}>Index · basis</span>
          <b>
            {formatPrice(summary.indexPrice)} <small className={basis >= 0 ? "up" : "down"}>{signedPct(basis, 3)}</small>
          </b>
        </div>
      </div>
      {rates.length > 0 && (
        <>
          <div className={styles.row}>
            <span className={styles.label}>Last {rates.length} settlements</span>
            {avg != null && (
              <span>
                avg <b className="num">{fundingPct(avg)}</b>
              </span>
            )}
          </div>
          <SignedBars values={rates} label={`Funding of the last ${rates.length} settlements, average ${avg != null ? fundingPct(avg) : "n/a"}`} />
        </>
      )}
    </section>
  );
}

function OpenInterestCard({ summary, base, history }: { summary: DerivSummary; base: string; history: number[] }) {
  const change = summary.openInterestChange24h;
  return (
    <section className={styles.card} aria-label="Open interest">
      <div className={styles.cardHead}>
        <span className={styles.label}>Open interest</span>
        {change != null && (
          <span className={`badge ${change >= 0 ? "badge-up" : "badge-down"}`} title="Change over 24 hours">
            {signedPct(change)} 24h
          </span>
        )}
      </div>
      {summary.openInterest == null ? (
        <div className="empty-state">Open interest is unavailable right now.</div>
      ) : (
        <>
          <div className={styles.row}>
            <span className={styles.mid}>{usd(summary.openInterestValue ?? 0)}</span>
            <span className="num">
              {formatQty(summary.openInterest)} {base}
            </span>
          </div>
          <Sparkline values={history} label="Open interest over the last 48 hours" />
        </>
      )}
    </section>
  );
}

function RatioRow({ title, point }: { title: string; point: RatioPoint }) {
  const long = point.long * 100;
  const short = point.short * 100;
  return (
    <div className={styles.kv} aria-label={`${title}: ${long.toFixed(1)}% long, ${short.toFixed(1)}% short`}>
      <div className={styles.row}>
        <span>{title}</span>
        <b className="num">{point.ratio.toFixed(2)}</b>
      </div>
      <div className={styles.ratio} aria-hidden>
        <span className={styles.ratioLong} style={{ flexGrow: long }} />
        <span className={styles.ratioShort} style={{ flexGrow: short }} />
      </div>
      <div className={styles.ratioLegend}>
        <span className="up">▲ {long.toFixed(1)}% long</span>
        <span className="down">{short.toFixed(1)}% short ▼</span>
      </div>
    </div>
  );
}

function RatioCard({ accounts, top }: { accounts: RatioPoint | null; top: RatioPoint | null }) {
  return (
    <section className={styles.card} aria-label="Long/short ratio">
      <span className={styles.label}>Long / short ratio</span>
      {!accounts && !top && <div className="empty-state">No long/short statistics for this market.</div>}
      {accounts && <RatioRow title="All accounts" point={accounts} />}
      {top && <RatioRow title="Top traders (positions)" point={top} />}
    </section>
  );
}

function ChartToggles() {
  const settings = useMarketsSettings();
  return (
    <section className={styles.card} aria-label="Chart panes">
      <span className={styles.label}>Show on chart</span>
      <div className={styles.toggles}>
        <label className={styles.toggle}>
          <input type="checkbox" checked={settings.fundingPane} onChange={(e) => setMarketsSettings({ fundingPane: e.target.checked })} />
          Funding rate pane
        </label>
        <label className={styles.toggle}>
          <input type="checkbox" checked={settings.oiPane} onChange={(e) => setMarketsSettings({ oiPane: e.target.checked })} />
          Open interest pane
        </label>
      </div>
    </section>
  );
}
