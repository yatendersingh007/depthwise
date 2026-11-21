"use client";

import { useState } from "react";
import LockBadge from "@/components/LockBadge";
import { Icon } from "@/components/shell/Icon";
import { useEntitlement } from "@/hooks/useEntitlement";
import { HISTORY_OPTIONS } from "@/lib/backtest";
import { MAX_PORTFOLIO, updateSettings, type LabSettings } from "./store";
import { NumField, Section, SelectField } from "./fields";

const SYMBOL = /^[A-Z0-9]{2,20}$/;

/** Capital, costs, fill model, history length and the portfolio symbol list. */
export default function SettingsPanel({ settings, focused }: { settings: LabSettings; focused: string }) {
  const [draft, setDraft] = useState("");
  const portfolioAllowed = useEntitlement("portfolioBacktests").allowed;
  const add = () => {
    const sym = draft.trim().toUpperCase();
    if (!SYMBOL.test(sym) || settings.symbols.includes(sym) || settings.symbols.length >= MAX_PORTFOLIO) return;
    updateSettings({ symbols: [...settings.symbols, sym] });
    setDraft("");
  };

  return (
    <div className="lab-settings">
      <Section title="Account & costs">
        <NumField label="Capital" suffix="USDT" value={settings.capital} min={1} max={1e12} onChange={(capital) => updateSettings({ capital })} />
        <NumField label="Commission" suffix="% per side" value={settings.commissionPct} min={0} max={5} step={0.001} onChange={(commissionPct) => updateSettings({ commissionPct })} />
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
        <SelectField
          label="History"
          value={String(settings.bars)}
          options={HISTORY_OPTIONS.map((n) => ({ value: String(n), label: n ? `${n.toLocaleString()} bars` : "All history" }))}
          onChange={(v) => updateSettings({ bars: Number(v) })}
        />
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
