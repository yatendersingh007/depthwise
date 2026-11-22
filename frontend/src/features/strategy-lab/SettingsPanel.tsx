"use client";

import { useState } from "react";
import LockBadge from "@/components/LockBadge";
import { Icon } from "@/components/shell/Icon";
import { useEntitlement } from "@/hooks/useEntitlement";
import { HISTORY_OPTIONS, MAX_HISTORY_BARS } from "@/lib/backtest";
import { liquidationDistancePct } from "@/lib/strategy/engine";
import { RANGE_PRESETS, finerInterval, rangeProblem, resolveRange } from "@/lib/strategy/range";
import type { StrategySpec } from "@/lib/strategy/spec";
import { INTERVAL_SECONDS, intervalLabel, type Interval } from "@/lib/types";
import { MAX_LEVERAGE, MAX_PORTFOLIO, MAX_PYRAMIDING, updateSettings, type LabSettings } from "./store";
import { NumField, Section, Seg, SelectField } from "./fields";

const SYMBOL = /^[A-Z0-9]{2,20}$/;
const DAY = 86400;

/** "YYYY-MM-DD" (UTC) for a date input, or "". */
const toDateInput = (sec: number | null) => (sec == null ? "" : new Date(sec * 1000).toISOString().slice(0, 10));
/** A date input's value as unix seconds at 00:00 UTC (or the end of that day), or null. */
const fromDateInput = (v: string, endOfDay = false) => {
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) + (endOfDay ? DAY - 1 : 0) : null;
};

/**
 * The settings that shape a result (the editable half of the Assumptions zone): test range, account
 * and costs, position rules (leverage, pyramiding), market (spot or perpetual with funding),
 * intrabar precision and the portfolio symbol list.
 */
export default function SettingsPanel({
  settings,
  focused,
  interval,
  spec,
}: {
  settings: LabSettings;
  focused: string;
  interval: Interval;
  /** The rule strategy being edited, to check its stop against the liquidation distance; null for scripts. */
  spec: StrategySpec | null;
}) {
  const [draft, setDraft] = useState("");
  const portfolioAllowed = useEntitlement("portfolioBacktests").allowed;
  const add = () => {
    const sym = draft.trim().toUpperCase();
    if (!SYMBOL.test(sym) || settings.symbols.includes(sym) || settings.symbols.length >= MAX_PORTFOLIO) return;
    updateSettings({ symbols: [...settings.symbols, sym] });
    setDraft("");
  };

  const now = Math.floor(Date.now() / 1000);
  const problem = rangeProblem(settings, now);
  const step = INTERVAL_SECONDS[interval];
  const dates = resolveRange(settings, now);
  const span = dates ? dates.end - dates.start : (settings.range === "bars" && settings.bars > 0 ? settings.bars : MAX_HISTORY_BARS) * step;
  const symbolCount = settings.portfolio && settings.symbols.length ? settings.symbols.length : 1;
  const ltf = finerInterval(interval, span, Math.floor(150_000 / symbolCount));
  const liqDist = liquidationDistancePct(settings.leverage, settings.maintenancePct);
  const stopPct = spec?.risk.stopLoss?.type === "percent" ? spec.risk.stopLoss.value : null;

  return (
    <div className="lab-settings">
      <Section title="Test range">
        <SelectField
          label="Test"
          value={settings.range}
          options={RANGE_PRESETS}
          onChange={(range) =>
            updateSettings(range === "custom" && settings.from == null ? { range, from: now - 90 * DAY - (now % DAY), to: null } : { range })
          }
        />
        {settings.range === "bars" && (
          <SelectField
            label="Bars"
            value={String(settings.bars)}
            options={HISTORY_OPTIONS.filter((n) => n > 0).map((n) => ({ value: String(n), label: `Last ${n.toLocaleString()}` }))}
            onChange={(v) => updateSettings({ bars: Number(v) })}
          />
        )}
        {settings.range === "custom" && (
          <div className="lab-dates">
            <label className="field">
              <span>From</span>
              <input type="date" className="input" value={toDateInput(settings.from)} max={toDateInput(now)} onChange={(e) => updateSettings({ from: fromDateInput(e.target.value) })} />
            </label>
            <label className="field">
              <span>
                To <em>empty = today</em>
              </span>
              <input type="date" className="input" value={toDateInput(settings.to)} max={toDateInput(now)} onChange={(e) => updateSettings({ to: e.target.value ? fromDateInput(e.target.value, true) : null })} />
            </label>
          </div>
        )}
        {problem ? (
          <p className="lab-hint warn" role="alert">
            {problem}
          </p>
        ) : (
          dates && <p className="lab-hint">Dates are UTC. Earlier bars are loaded to warm up indicators; trading starts at the first date.</p>
        )}
      </Section>

      <Section title="Account & costs">
        <NumField label="Capital" suffix="USDT" value={settings.capital} min={1} max={1e12} onChange={(capital) => updateSettings({ capital })} />
        <NumField label="Taker fee" suffix="% market, stops" value={settings.commissionPct} min={0} max={5} step={0.001} onChange={(commissionPct) => updateSettings({ commissionPct })} />
        <NumField label="Maker fee" suffix="% take-profit" value={settings.makerFeePct} min={0} max={5} step={0.001} onChange={(makerFeePct) => updateSettings({ makerFeePct })} />
        <NumField label="Slippage" suffix="bps" value={settings.slippageBps} min={0} max={500} step={0.1} onChange={(slippageBps) => updateSettings({ slippageBps })} />
        <NumField label="Slippage" suffix="ticks" value={settings.slippageTicks} min={0} max={1000} onChange={(slippageTicks) => updateSettings({ slippageTicks })} />
        <NumField label="Tick size" suffix="0 = auto" value={settings.tickSize} min={0} max={1e6} step={0.00000001} onChange={(tickSize) => updateSettings({ tickSize })} />
        <SelectField
          label="Fill orders at"
          value={settings.fill}
          options={[
            { value: "nextOpen", label: "Next bar open" },
            { value: "close", label: "Signal bar close" },
          ]}
          onChange={(fill) => updateSettings({ fill })}
        />
      </Section>

      <Section title="Position">
        <NumField label="Leverage" suffix="x" value={settings.leverage} min={1} max={MAX_LEVERAGE} step={0.5} onChange={(leverage) => updateSettings({ leverage })} />
        {settings.leverage > 1 && (
          <NumField label="Maintenance margin" suffix="%" value={settings.maintenancePct} min={0} max={10} step={0.05} onChange={(maintenancePct) => updateSettings({ maintenancePct })} />
        )}
        <NumField label="Extra entries" suffix="same direction" value={settings.pyramiding} min={0} max={MAX_PYRAMIDING} onChange={(pyramiding) => updateSettings({ pyramiding })} />
        {liqDist != null && (
          <p className="lab-hint warn" role="status">
            At {settings.leverage}x a full-size position is liquidated about {liqDist.toFixed(1)}% against it.
            {stopPct != null &&
              (stopPct >= liqDist
                ? ` Your ${stopPct}% stop sits beyond that, so liquidation would come first: tighten the stop or lower the leverage.`
                : ` Your ${stopPct}% stop is inside that distance.`)}
          </p>
        )}
        {settings.pyramiding > 0 && <p className="lab-hint">Repeat entry signals add to an open position; adds keep the first entry&apos;s stop and target.</p>}
      </Section>

      <Section title="Market">
        <div className="field">
          <span>Contract</span>
          <Seg
            label="Contract type"
            value={settings.market}
            options={[
              { value: "spot", label: "Spot" },
              { value: "perp", label: "Perpetual" },
            ]}
            onChange={(market) => updateSettings({ market })}
          />
        </div>
        {settings.market === "perp" && (
          <>
            <NumField label="Funding estimate" suffix="% per 8h" value={settings.fundingPct} min={-1} max={1} step={0.0001} onChange={(fundingPct) => updateSettings({ fundingPct })} />
            <label className="check">
              <input type="checkbox" checked={settings.fundingHistory} onChange={(e) => updateSettings({ fundingHistory: e.target.checked })} />
              Use settled rates from the exchange where available
            </label>
            <p className="lab-hint">Funding is paid on open positions at each settlement time (with settled rates, as often as the venue settles; the estimate uses 00:00, 08:00 and 16:00 UTC): longs pay a positive rate, shorts receive it.</p>
          </>
        )}
      </Section>

      <Section title="Precision">
        <label className="check">
          <input type="checkbox" checked={settings.intrabar} onChange={(e) => updateSettings({ intrabar: e.target.checked })} />
          Intrabar precision
        </label>
        <p className={`lab-hint ${settings.intrabar && !ltf ? "warn" : ""}`}>
          {ltf
            ? `Checks stops, targets and trailing stops on ${intervalLabel(ltf)} candles inside each ${intervalLabel(interval)} bar, so a bar that reaches both is settled by what came first. Loads more data.`
            : `No finer candles fit this ${intervalLabel(interval)} test; stops are assumed to fill before targets inside a bar.`}
        </p>
      </Section>

      <Section
        title="Portfolio"
        aside={
          <label className="lab-switch">
            <input
              type="checkbox"
              checked={settings.portfolio}
              disabled={!settings.portfolio && !portfolioAllowed}
              onChange={(e) => updateSettings({ portfolio: e.target.checked })}
            />
            <span>Test several symbols</span>
            <LockBadge feature="portfolioBacktests" />
          </label>
        }
      >
        {settings.portfolio ? (
          <>
            <p className="lab-hint">One shared cash account across all symbols, same timeframe. History is capped at 50,000 bars per symbol.</p>
            <ul className="lab-chips" aria-label="Portfolio symbols">
              {settings.symbols.map((s) => (
                <li key={s} className="badge">
                  {s}
                  <button type="button" className="lab-chip-x" aria-label={`Remove ${s}`} onClick={() => updateSettings({ symbols: settings.symbols.filter((x) => x !== s) })}>
                    <Icon name="close" size={12} />
                  </button>
                </li>
              ))}
            </ul>
            {settings.symbols.length === 0 && <p className="lab-hint warn">No symbols: the focused chart&apos;s {focused} is used.</p>}
            <form
              className="lab-param-add"
              onSubmit={(e) => {
                e.preventDefault();
                add();
              }}
            >
              <input className="input" aria-label="Add symbol" placeholder="e.g. BNBUSDT" value={draft} maxLength={20} onChange={(e) => setDraft(e.target.value)} />
              <button type="submit" className="btn small" disabled={!SYMBOL.test(draft.trim().toUpperCase()) || settings.symbols.length >= MAX_PORTFOLIO}>
                Add
              </button>
              <button type="button" className="btn small" disabled={settings.symbols.includes(focused) || settings.symbols.length >= MAX_PORTFOLIO} onClick={() => updateSettings({ symbols: [...settings.symbols, focused] })}>
                + {focused}
              </button>
            </form>
          </>
        ) : (
          <p className="lab-hint">Testing {focused} on the focused chart&apos;s timeframe.</p>
        )}
      </Section>
    </div>
  );
}
