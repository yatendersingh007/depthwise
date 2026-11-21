"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AreaSeries, ColorType, LineSeries, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from "lightweight-charts";
import { chartPalette, useTheme } from "@/lib/theme";
import { fetchHistory } from "@/lib/api";
import { HISTORY_OPTIONS, MAX_HISTORY_BARS, STRATEGIES, downsample, runBacktest, type BacktestResult, type BacktestSettings, type Trade } from "@/lib/backtest";
import { formatMoney, formatPct, formatPrice, formatTime } from "@/lib/format";
import { intervalLabel, type Candle, type Interval } from "@/lib/types";

export interface TesterTrades {
  symbol: string;
  interval: Interval;
  trades: Trade[];
}

interface Props {
  symbol: string;
  interval: Interval;
  settings: BacktestSettings;
  onSettings: (s: BacktestSettings) => void;
  /** Reports trades so the chart can mark them; null when there are none to show. */
  onTrades: (t: TesterTrades | null) => void;
}

const TRADE_PAGE = 200;
const EXIT_LABELS: Record<Trade["exitReason"], string> = { signal: "Signal", stop: "Stop loss", take: "Take profit", end: "Still open" };

export default function StrategyTester({ symbol, interval, settings, onSettings, onTrades }: Props) {
  const [data, setData] = useState<{ key: string; candles: Candle[]; complete: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<{ loaded: number; total: number } | null>(null);
  const [reload, setReload] = useState(0);
  const [tab, setTab] = useState<"overview" | "trades">("overview");

  // Results only use candles fetched for the current symbol/interval/length.
  const key = `${symbol}:${interval}:${settings.bars}`;

  useEffect(() => {
    const ctrl = new AbortController();
    const want = settings.bars || MAX_HISTORY_BARS;
    setError(null);
    setLoading(true);
    setProgress(null);
    // Throttle progress renders: chunks can land several times a second.
    let lastPaint = 0;
    fetchHistory(symbol, interval, want, ctrl.signal, (loaded, total) => {
      const now = performance.now();
      if (now - lastPaint > 150 || loaded >= total) {
        lastPaint = now;
        setProgress({ loaded, total });
      }
    })
      .then(({ candles, complete }) => {
        setData({ key: `${symbol}:${interval}:${settings.bars}`, candles, complete });
        setLoading(false);
        setProgress(null);
      })
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setError(String(err.message ?? err));
        setLoading(false);
        setProgress(null);
      });
    return () => ctrl.abort();
  }, [symbol, interval, settings.bars, reload]);

  const candles = data?.key === key ? data.candles : null;
  const result = useMemo(() => (candles?.length ? runBacktest(candles, settings) : null), [candles, settings]);

  useEffect(() => {
    onTrades(result ? { symbol, interval, trades: result.trades } : null);
  }, [result, symbol, interval, onTrades]);
  useEffect(() => () => onTrades(null), [onTrades]);

  const set = (patch: Partial<BacktestSettings>) => onSettings({ ...settings, ...patch });
  const setParams = <K extends "maCross" | "rsiReversion" | "macdCross" | "bbReversion">(k: K, patch: Partial<BacktestSettings[K]>) =>
    onSettings({ ...settings, [k]: { ...settings[k], ...patch } });
  const strategy = STRATEGIES.find((s) => s.value === settings.strategy)!;

  return (
    <section className="tester" aria-label="Strategy tester">
      <form className="tester-form" onSubmit={(e) => e.preventDefault()}>
        <label className="field wide">
          <span>Strategy</span>
          <select value={settings.strategy} onChange={(e) => set({ strategy: e.target.value as BacktestSettings["strategy"] })}>
            {STRATEGIES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <p className="tester-desc">{strategy.description}</p>

        {settings.strategy === "maCross" && (
          <>
            <label className="field">
              <span>MA type</span>
              <select value={settings.maCross.type} onChange={(e) => setParams("maCross", { type: e.target.value as "sma" | "ema" })}>
                <option value="ema">EMA</option>
                <option value="sma">SMA</option>
              </select>
            </label>
            <NumField label="Fast length" value={settings.maCross.fast} min={1} max={500} onChange={(fast) => setParams("maCross", { fast })} />
            <NumField label="Slow length" value={settings.maCross.slow} min={2} max={500} onChange={(slow) => setParams("maCross", { slow })} />
          </>
        )}
        {settings.strategy === "rsiReversion" && (
          <>
            <NumField label="RSI length" value={settings.rsiReversion.period} min={2} max={200} onChange={(period) => setParams("rsiReversion", { period })} />
            <NumField label="Oversold" value={settings.rsiReversion.oversold} min={1} max={99} onChange={(oversold) => setParams("rsiReversion", { oversold })} />
            <NumField label="Overbought" value={settings.rsiReversion.overbought} min={1} max={99} onChange={(overbought) => setParams("rsiReversion", { overbought })} />
          </>
        )}
        {settings.strategy === "macdCross" && (
          <>
            <NumField label="Fast length" value={settings.macdCross.fast} min={1} max={200} onChange={(fast) => setParams("macdCross", { fast })} />
            <NumField label="Slow length" value={settings.macdCross.slow} min={2} max={200} onChange={(slow) => setParams("macdCross", { slow })} />
            <NumField label="Signal" value={settings.macdCross.signal} min={1} max={200} onChange={(signal) => setParams("macdCross", { signal })} />
          </>
        )}
        {settings.strategy === "bbReversion" && (
          <>
            <NumField label="Length" value={settings.bbReversion.period} min={2} max={200} onChange={(period) => setParams("bbReversion", { period })} />
            <NumField label="Std dev" value={settings.bbReversion.mult} min={0.1} max={10} step={0.1} onChange={(mult) => setParams("bbReversion", { mult })} />
          </>
        )}

        <div className="field-sep" />
        <label className="field">
          <span>Direction</span>
          <select value={settings.direction} onChange={(e) => set({ direction: e.target.value as "long" | "both" })}>
            <option value="long">Long only</option>
            <option value="both">Long &amp; short</option>
          </select>
        </label>
        <NumField label="Capital (USDT)" value={settings.capital} min={1} max={1e9} onChange={(capital) => set({ capital })} />
        <NumField label="Order size" suffix="% equity" value={settings.sizePct} min={1} max={100} onChange={(sizePct) => set({ sizePct })} />
        <NumField label="Commission" suffix="%" value={settings.feePct} min={0} max={5} step={0.01} onChange={(feePct) => set({ feePct })} />
        <NumField label="Stop loss" suffix="% (0 = off)" value={settings.stopPct} min={0} max={99} step={0.1} onChange={(stopPct) => set({ stopPct })} />
        <NumField label="Take profit" suffix="% (0 = off)" value={settings.takePct} min={0} max={1000} step={0.1} onChange={(takePct) => set({ takePct })} />
        <label className="field">
          <span>History</span>
          <select value={settings.bars} onChange={(e) => set({ bars: Number(e.target.value) })}>
            {HISTORY_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n ? `${n.toLocaleString()} bars` : "All history"}
              </option>
            ))}
          </select>
        </label>
      </form>

      <div className="tester-results">
        <div className="tester-head">
          <div className="tester-tabs" role="tablist">
            <button role="tab" aria-selected={tab === "overview"} className={tab === "overview" ? "active" : ""} onClick={() => setTab("overview")}>
              Overview
            </button>
            <button role="tab" aria-selected={tab === "trades"} className={tab === "trades" ? "active" : ""} onClick={() => setTab("trades")}>
              List of trades{result ? ` (${result.trades.length})` : ""}
            </button>
          </div>
          <span className="tester-range">
            {symbol} · {intervalLabel(interval)}
            {candles &&
              candles.length > 0 &&
              ` · ${candles.length.toLocaleString()} bars · ${formatTime(candles[0].time)} – ${formatTime(candles[candles.length - 1].time)}${
                data?.complete ? " (full history)" : ""
              }`}
          </span>
          <button className="btn" onClick={() => setReload((r) => r + 1)} disabled={loading} title="Fetch the latest candles and rerun">
            {loading ? "Loading…" : "Refresh"}
          </button>
        </div>

        {error && <div className="tester-msg error">Couldn&apos;t load history: {error}</div>}
        {!error && result && <Stats result={result} />}
        {!error && result && tab === "overview" && <EquityChart result={result} />}
        {!error && result && tab === "trades" && <TradeList trades={result.trades} />}
        {!error && loading && progress && progress.total > 5000 && (
          <div className="tester-progress" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.loaded}>
            <div className="bar" style={{ width: `${(progress.loaded / progress.total) * 100}%` }} />
            <span>
              Loading history… {progress.loaded.toLocaleString()} / {progress.total.toLocaleString()} bars
            </span>
          </div>
        )}
        {!error && !result && <div className="tester-msg">{loading ? "Loading history…" : "No data."}</div>}
        <p className="tester-note">
          Simulated on closed bars: signals at a bar&apos;s close fill at the next bar&apos;s open, with commission and no slippage. Past results
          don&apos;t predict future returns.
        </p>
      </div>
    </section>
  );
}

function Stats({ result }: { result: BacktestResult }) {
  const s = result.stats;
  const tone = (n: number) => (n > 0 ? "up" : n < 0 ? "down" : "");
  const items: [string, React.ReactNode, string?][] = [
    ["Net profit", <>{formatMoney(s.netProfit)} <small>{formatPct(s.netProfitPct)}</small></>, tone(s.netProfit)],
    ["Buy & hold", formatPct(s.buyHoldPct), tone(s.buyHoldPct)],
    ["Trades", s.trades.toLocaleString()],
    ["Win rate", formatPct(s.winRate, false)],
    ["Profit factor", Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : s.trades ? "∞" : "—"],
    ["Max drawdown", <>{formatMoney(s.maxDrawdown)} <small>{formatPct(-s.maxDrawdownPct)}</small></>, s.maxDrawdown > 0 ? "down" : ""],
    ["Avg trade", formatPct(s.avgTradePct), tone(s.avgTradePct)],
    ["Commission paid", formatMoney(s.fees)],
  ];
  return (
    <div className="stats">
      {items.map(([label, value, cls]) => (
        <div key={label} className="stat">
          <span>{label}</span>
          <b className={cls}>{value}</b>
        </div>
      ))}
    </div>
  );
}

function EquityChart({ result }: { result: BacktestResult }) {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const series = useRef<{ equity: ISeriesApi<"Area">; hold: ISeriesApi<"Line"> } | null>(null);
  const theme = useTheme();

  useEffect(() => {
    const chart = createChart(ref.current!, {
      autoSize: true,
      layout: { fontSize: 11, attributionLogo: true },
      grid: { vertLines: { visible: false } },
      // Small minimum spacing so fitContent can show the whole run, however long.
      timeScale: { timeVisible: true, secondsVisible: false, minBarSpacing: 0.05 },
      handleScroll: false,
      handleScale: false,
    });
    const hold = chart.addSeries(LineSeries, { lineWidth: 1, title: "Buy & hold", priceLineVisible: false, crosshairMarkerVisible: false });
    const equity = chart.addSeries(AreaSeries, { lineWidth: 2, title: "Strategy", priceLineVisible: false });
    chartRef.current = chart;
    series.current = { equity, hold };
    return () => {
      chart.remove();
      chartRef.current = null;
      series.current = null;
    };
  }, []);

  useEffect(() => {
    const C = chartPalette();
    chartRef.current?.applyOptions({
      layout: { background: { type: ColorType.Solid, color: C.bg }, textColor: C.text, fontFamily: C.fontFamily },
      grid: { horzLines: { color: C.grid } },
      rightPriceScale: { borderColor: C.border },
      timeScale: { borderColor: C.border },
    });
    series.current?.hold.applyOptions({ color: C.muted });
    series.current?.equity.applyOptions({ lineColor: C.line, topColor: C.areaTop, bottomColor: C.areaBottom });
  }, [theme]);

  useEffect(() => {
    const s = series.current;
    if (!s) return;
    const toLine = (pts: { time: number; value: number }[]) => pts.map((p) => ({ time: p.time as UTCTimestamp, value: p.value }));
    // Long tests can have 100k+ points; the chart only needs a few thousand to look the same.
    s.equity.setData(toLine(downsample(result.equity, 2000)));
    s.hold.setData(toLine(downsample(result.benchmark, 2000)));
    chartRef.current?.timeScale().fitContent();
  }, [result]);

  return (
    <div className="equity">
      <div ref={ref} className="equity-chart" />
      <div className="equity-legend">
        <span className="swatch strategy" /> Strategy equity <span className="swatch hold" /> Buy &amp; hold
      </div>
    </div>
  );
}

function TradeList({ trades }: { trades: Trade[] }) {
  const [shown, setShown] = useState(TRADE_PAGE);
  useEffect(() => setShown(TRADE_PAGE), [trades]);
  if (trades.length === 0) return <div className="tester-msg">No trades. Try a longer history or different settings.</div>;
  const first = Math.max(0, trades.length - shown);
  return (
    <div className="trades">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Side</th>
            <th>Entry</th>
            <th className="num-col">Entry price</th>
            <th>Exit</th>
            <th className="num-col">Exit price</th>
            <th>Exit reason</th>
            <th className="num-col">P&amp;L</th>
            <th className="num-col">P&amp;L %</th>
          </tr>
        </thead>
        <tbody>
          {trades
            .slice(first)
            .map((t, i) => ({ t, n: first + i + 1 }))
            .reverse()
            .map(({ t, n }) => (
              <tr key={n}>
                <td>{n}</td>
                <td className={t.side === "long" ? "up" : "down"}>{t.side === "long" ? "Long" : "Short"}</td>
                <td>{formatTime(t.entryTime)}</td>
                <td className="num-col">{formatPrice(t.entryPrice)}</td>
                <td>{formatTime(t.exitTime)}</td>
                <td className="num-col">{formatPrice(t.exitPrice)}</td>
                <td>{EXIT_LABELS[t.exitReason]}</td>
                <td className={`num-col ${t.pnl >= 0 ? "up" : "down"}`}>{formatMoney(t.pnl)}</td>
                <td className={`num-col ${t.pnl >= 0 ? "up" : "down"}`}>{formatPct(t.pnlPct)}</td>
              </tr>
            ))}
        </tbody>
      </table>
      {first > 0 && (
        <button className="btn more" onClick={() => setShown((n) => n + TRADE_PAGE)}>
          Show {Math.min(TRADE_PAGE, first).toLocaleString()} older trades ({first.toLocaleString()} hidden)
        </button>
      )}
    </div>
  );
}

/** Number input that only reports values inside [min, max] and tolerates half-typed text. */
function NumField({
  label,
  value,
  min,
  max,
  step = 1,
  suffix,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  onChange: (v: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <label className="field">
      <span>
        {label}
        {suffix && <em> {suffix}</em>}
      </span>
      <input
        type="number"
        value={text}
        min={min}
        max={max}
        step={step}
        onChange={(e) => {
          setText(e.target.value);
          const n = Number(e.target.value);
          if (e.target.value.trim() !== "" && Number.isFinite(n) && n >= min && n <= max) onChange(step >= 1 ? Math.round(n) : n);
        }}
        onBlur={() => setText(String(value))}
      />
    </label>
  );
}
