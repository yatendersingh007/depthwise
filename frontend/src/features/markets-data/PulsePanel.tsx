"use client";

import { useState } from "react";
import { formatPrice } from "@/lib/format";
import { baseOf, isChartsOnly, isUnservedSymbol } from "@/lib/markets";
import { useWorkspace } from "@/lib/workspace";
import { Sparkline } from "@/features/markets/MiniCharts";
import { useNow } from "@/features/markets/useNow";
import { api, sourceShown, useDataSources, type CalendarEvent, type CryptoOverview, type Envelope, type FxNewsItem, type Headline, type Sentiment } from "./api";
import { DataCard } from "./DataCard";
import { ago, compactUsd, direction, sentimentBand, signedPct } from "./format";
import { useEnvelope } from "./useEnvelope";
import styles from "./markets-data.module.css";

/**
 * "Pulse" sidebar tab: the crypto market at a glance (CoinMarketCap), the daily sentiment index
 * (alternative.me), recent headlines about the coin on the focused chart (GDELT), and forex news
 * plus upcoming economic events (Myfxbook RSS, non-commercial use only). A card whose
 * source is off or has no key on this server is not shown at all.
 */
export default function PulsePanel() {
  const ws = useWorkspace();
  const sources = useDataSources();
  // Unserved and Indian (charts-only) markets are never sent to a data provider: show BTC instead.
  const coin = isUnservedSymbol(ws.symbol) || isChartsOnly(ws.symbol) ? "BTC" : baseOf(ws.symbol).toUpperCase();
  const shown = (id: string) => sourceShown(sources, id);
  const none = sources.status === "ready" && !["cmc", "feargreed", "gdelt", "myfxbook"].some(shown);

  return (
    <div className={styles.panel}>
      {sources.status === "loading" && <div className="skeleton" style={{ height: 140, borderRadius: "var(--r-md)" }} aria-hidden />}
      {shown("cmc") && <OverviewCard />}
      {shown("feargreed") && <SentimentCard />}
      {shown("gdelt") && <NewsCard coin={coin} />}
      {shown("myfxbook") && <CalendarCard />}
      {shown("myfxbook") && <FxNewsCard />}
      {none && <div className="empty-state">No market-wide data sources are enabled on this server. The operator can add them in the server settings.</div>}
    </div>
  );
}

function OverviewCard() {
  const state = useEnvelope<CryptoOverview>("cmc", (s) => api.overview(s), 5 * 60_000);
  const [all, setAll] = useState(false);
  return (
    <DataCard title="Crypto market" state={state} skeletonHeight={180}>
      {(env: Envelope<CryptoOverview>) => {
        const o = env.data;
        const rows = all ? o.top : o.top.slice(0, 10);
        return (
          <>
            <div className={styles.statGrid}>
              <Stat label="Total market cap" value={compactUsd(o.totalMarketCap)} change={o.marketCapChange24hPct} />
              <Stat label="24h volume" value={compactUsd(o.totalVolume24h)} />
              <Stat label="BTC dominance" value={o.btcDominance == null ? "n/a" : `${o.btcDominance.toFixed(1)}%`} />
              <Stat label="ETH dominance" value={o.ethDominance == null ? "n/a" : `${o.ethDominance.toFixed(1)}%`} />
              {o.stablecoinMarketCap != null && <Stat label="Stablecoins" value={compactUsd(o.stablecoinMarketCap)} />}
              {o.defiMarketCap != null && <Stat label="DeFi" value={compactUsd(o.defiMarketCap)} />}
            </div>
            {o.top.length > 0 && (
              <div className={styles.tableWrap}>
                <table className={styles.table}>
                  <caption className="sr-only">Largest coins by market cap</caption>
                  <thead>
                    <tr>
                      <th scope="col">#</th>
                      <th scope="col">Coin</th>
                      <th scope="col" className={styles.numCol}>
                        Price
                      </th>
                      <th scope="col" className={styles.numCol}>
                        24h
                      </th>
                      <th scope="col" className={styles.numCol}>
                        Mkt cap
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((c) => (
                      <tr key={c.rank}>
                        <td className="num">{c.rank}</td>
                        <td title={c.name}>{c.symbol}</td>
                        <td className={`num ${styles.numCol}`}>{c.price == null ? "n/a" : formatPrice(c.price)}</td>
                        <td className={`num ${styles.numCol} ${direction(c.change24hPct)}`}>{signedPct(c.change24hPct)}</td>
                        <td className={`num ${styles.numCol}`}>{compactUsd(c.marketCap)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {o.top.length > 10 && (
              <button className={`btn small ${styles.more}`} onClick={() => setAll((v) => !v)} aria-expanded={all}>
                {all ? "Show top 10" : `Show top ${o.top.length}`}
              </button>
            )}
          </>
        );
      }}
    </DataCard>
  );
}

function Stat({ label, value, change }: { label: string; value: string; change?: number | null }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <b className="num">{value}</b>
      {change !== undefined && <small className={`num ${direction(change)}`}>{signedPct(change)} 24h</small>}
    </div>
  );
}

function SentimentCard() {
  const state = useEnvelope<Sentiment>("feargreed", (s) => api.fearGreed(s), 10 * 60_000);
  return (
    <DataCard title="Fear & Greed" state={state} skeletonHeight={90} empty={(env) => (env.data.latest ? null : "No reading published yet.")}>
      {(env) => {
        const latest = env.data.latest!;
        const band = sentimentBand(latest.value);
        const prev = env.data.history.at(-2);
        const week = env.data.history.at(-8);
        return (
          <>
            <div className={styles.gaugeRow}>
              <div className={styles.gauge} role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={latest.value} aria-label={`Sentiment ${latest.value} of 100, ${band.label}`}>
                <div className={styles.gaugeTrack} aria-hidden>
                  <span className={styles.gaugeMark} style={{ left: `${latest.value}%` }} />
                </div>
                <div className={styles.gaugeScale} aria-hidden>
                  <span>Fear</span>
                  <span>Greed</span>
                </div>
              </div>
              <div className={styles.gaugeValue}>
                <b className={`num ${styles.big}`}>{latest.value}</b>
                <span className={`badge ${band.tone === "warn" ? "badge-warn" : band.tone === "info" ? "badge-accent" : ""}`}>{band.label}</span>
              </div>
            </div>
            <div className={styles.row}>
              {prev && (
                <span>
                  Yesterday <b className="num">{prev.value}</b>
                </span>
              )}
              {week && (
                <span>
                  A week ago <b className="num">{week.value}</b>
                </span>
              )}
            </div>
            {env.data.history.length > 2 && <Sparkline values={env.data.history.map((p) => p.value)} label={`Sentiment over the last ${env.data.history.length} days`} />}
          </>
        );
      }}
    </DataCard>
  );
}

function NewsCard({ coin }: { coin: string }) {
  const state = useEnvelope<Headline[]>(`news:${coin}`, (s) => api.news(coin, s), 10 * 60_000);
  const now = useNow(60_000);
  return (
    <DataCard
      title={`${coin} headlines`}
      state={state}
      skeletonHeight={160}
      slowNote="Still loading headlines. The news index can take up to 20 seconds to answer."
      empty={(env) => (env.data.length ? null : `No recent English-language headlines mention ${coin}.`)}>
      {(env) => (
        <ul className={styles.news}>
          {env.data.slice(0, 12).map((h) => (
            <li key={h.url}>
              <a href={h.url} target="_blank" rel="noopener noreferrer nofollow" className={styles.headline}>
                {h.title}
              </a>
              <span className={styles.newsMeta}>
                {h.domain} · <time dateTime={new Date(h.seenAt).toISOString()}>{ago(h.seenAt, now)}</time>
              </span>
            </li>
          ))}
        </ul>
      )}
    </DataCard>
  );
}

const IMPACT_LABEL: Record<string, string> = { high: "High", medium: "Medium", low: "Low", none: "Holiday / no impact" };

/** "Sun 22 Nov, 21:45 UTC". */
function eventTime(ms: number): string {
  const d = new Date(ms);
  const day = d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  return `${day}, ${time} UTC`;
}

function CalendarCard() {
  const state = useEnvelope<CalendarEvent[]>("fx-calendar", (s) => api.fxCalendar(s), 10 * 60_000);
  return (
    <DataCard
      title="Economic calendar"
      state={state}
      skeletonHeight={120}
      empty={(env) => (env.data.length ? null : "No upcoming events in the feed right now.")}>
      {(env) => (
        <ul className={styles.news}>
          {env.data.slice(0, 12).map((e) => {
            const numbers = [e.actual && `Actual ${e.actual}`, e.consensus && `Cons. ${e.consensus}`, e.previous && `Prev. ${e.previous}`].filter(Boolean).join(" · ");
            return (
              <li key={e.url + e.at}>
                <a href={e.url} target="_blank" rel="noopener noreferrer nofollow" className={styles.headline}>
                  {e.impact && e.impact !== "none" && (
                    <span className={styles.impact} data-impact={e.impact} title={`${IMPACT_LABEL[e.impact]} impact`} aria-label={`${IMPACT_LABEL[e.impact]} impact`} />
                  )}
                  {e.title}
                </a>
                <span className={styles.newsMeta}>
                  {[e.country, eventTime(e.at), numbers].filter(Boolean).join(" · ")}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </DataCard>
  );
}

function FxNewsCard() {
  const state = useEnvelope<FxNewsItem[]>("fx-news", (s) => api.fxNews(s), 10 * 60_000);
  const now = useNow(60_000);
  return (
    <DataCard
      title="Forex news"
      state={state}
      skeletonHeight={160}
      empty={(env) => (env.data.length ? null : "No forex news in the feed right now.")}>
      {(env) => (
        <ul className={styles.news}>
          {env.data.slice(0, 10).map((n) => (
            <li key={n.url}>
              <a href={n.url} target="_blank" rel="noopener noreferrer nofollow" className={styles.headline}>
                {n.title}
              </a>
              {n.summary && <span className={styles.newsSummary}>{n.summary}</span>}
              <span className={styles.newsMeta}>
                <time dateTime={new Date(n.publishedAt).toISOString()}>{ago(n.publishedAt, now)}</time>
              </span>
            </li>
          ))}
        </ul>
      )}
    </DataCard>
  );
}

