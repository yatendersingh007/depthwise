"use client";

import { CHARTS_ONLY_NOTE, isChartsOnly } from "@/lib/markets";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { fetchTickers } from "@/lib/api";
import { uid } from "@/lib/drawings";
import { formatPrice } from "@/lib/format";
import type { OverlayProps } from "@/lib/registry";
import { TIMEFRAMES, type Interval } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { ConditionRow, conditionProblem } from "./ConditionRow";
import {
  allowedFireModes,
  CHANNEL_LABEL,
  defaultCondition,
  defaultName,
  FIRE_HINT,
  FIRE_LABEL,
  FIRE_MODES,
  fireModeAfterRules,
  fireModeOf,
  fireModePatch,
  insertToken,
  isJsonText,
  MESSAGE_TOKENS,
  newAlertInput,
  previewMessage,
  quotaLine,
  TOKEN_HINT,
  type FireMode,
  type MessageToken,
} from "./describe";
import { EDITOR_OVERLAY_ID, editorTitle, type EditorData } from "./editorData";
import { AlertIcon } from "./icons";
import { inputFromLocal, localFromInput } from "./local";
import { useSession } from "./session";
import { createServerAlert, errorMessage, loadAlerts, updateServerAlert, useServerAlerts } from "./store";
import { CHANNELS, MAX_CONDITIONS, type AlertInput, type Condition } from "./types";
import s from "./alerts.module.css";

export { EDITOR_OVERLAY_ID, editorTitle, type EditorData };

const SYMBOL_RE = /^[A-Z0-9]{2,20}$/;

const COOLDOWNS: [number, string][] = [
  [0, "None"],
  [60, "1 minute"],
  [300, "5 minutes"],
  [900, "15 minutes"],
  [3600, "1 hour"],
  [14400, "4 hours"],
  [86400, "1 day"],
];

const EXPIRY_PRESETS: [string, string, number | null][] = [
  ["never", "Never", null],
  ["1d", "In 1 day", 86_400_000],
  ["7d", "In 1 week", 7 * 86_400_000],
  ["30d", "In 30 days", 30 * 86_400_000],
];

/** Device alerts are checked on each live tick: they fire once, or each time the rules turn true. */
const DEVICE_MODES: readonly FireMode[] = ["once", "every_tick"];
const DEVICE_HINT: Partial<Record<FireMode, string>> = {
  once: "Fires the first time the rules hold while Depthbeam is open, then waits to be reset.",
  every_tick: "Fires each time the rules turn true again while Depthbeam is open. Use a cooldown to limit repeats.",
};

/** "YYYY-MM-DDTHH:mm" in local time, for <input type="datetime-local">. */
function toLocalInput(ms: number) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

/** The symbol's last price for the message preview: the chart's when it shows the symbol, else one quote. */
function usePreviewPrice(symbol: string, given: number | null): number | null {
  const ws = useWorkspace();
  const [quote, setQuote] = useState<{ symbol: string; price: number } | null>(null);
  const bars = ws.chart?.symbol === symbol ? ws.chart.candles() : null;
  const fromChart = bars?.[bars.length - 1]?.close ?? null;
  const known = given ?? fromChart;
  useEffect(() => {
    if (known != null || !SYMBOL_RE.test(symbol)) return;
    let live = true;
    const t = setTimeout(() => {
      fetchTickers([symbol])
        .then((list) => {
          const p = list.find((x) => x.symbol === symbol)?.price;
          if (live && p != null) setQuote({ symbol, price: p });
        })
        .catch(() => undefined);
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [symbol, known]);
  return known ?? (quote?.symbol === symbol ? quote.price : null);
}

export default function AlertEditor({ data, close }: OverlayProps) {
  const ws = useWorkspace();
  const session = useSession();
  const { alert, local, draft, price = null } = (data ?? {}) as EditorData;
  // Signed out (or editing a device alert), the form saves to this browser and watches the price only.
  const device = local != null || (alert == null && session.status === "anonymous");
  const { available, phase, usage } = useServerAlerts();
  const [form, setForm] = useState<AlertInput>(() => (local ? inputFromLocal(local, ws.interval) : (alert ?? draft ?? newAlertInput(ws.symbol, ws.interval, price))));
  const [expiryMode, setExpiryMode] = useState(form.expiresAt == null ? "never" : "custom");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { symbol: useId(), interval: useId(), cooldown: useId(), expiry: useId(), expiryAt: useId(), name: useId(), message: useId(), messageHint: useId(), ruleLimit: useId(), quota: useId() };
  const livePrice = usePreviewPrice(form.symbol, price);

  useEffect(() => {
    if (!device && phase === "idle") void loadAlerts();
  }, [device, phase]);

  const patch = (p: Partial<AlertInput>) => setForm((f) => ({ ...f, ...p }));
  const mode = fireModeOf(form);
  const modes = device ? DEVICE_MODES : allowedFireModes(form.conditions);
  // Keep the stored (triggerMode, evaluateOn) pair one the rules allow as they change (indicator rules check at the close).
  const setConditions = (conditions: Condition[]) => setForm((f) => ({ ...f, conditions, ...(device ? {} : fireModeAfterRules({ ...f, conditions })) }));
  const full = form.conditions.length >= MAX_CONDITIONS;

  const messageRef = useRef<HTMLTextAreaElement>(null);
  const addToken = (token: MessageToken) => {
    const el = messageRef.current;
    const text = form.message ?? "";
    const { text: next, caret } = insertToken(text, token, el?.selectionStart ?? text.length, el?.selectionEnd ?? text.length);
    patch({ message: next });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  };
  const sample = livePrice ?? 64250.5;
  const preview = form.message?.trim()
    ? previewMessage(
        form.message,
        {
          symbol: form.symbol || "BTCUSDT",
          price: formatPrice(sample),
          interval: form.interval,
          time: `${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
          name: form.name.trim() || defaultName(form),
        },
        String(sample),
      )
    : null;

  // A new (or switched-on) server alert counts against the plan's active alerts.
  const quota = device ? null : quotaLine(usage, form.active && (!alert || !alert.active));
  const saveDisabledByQuota = quota?.full === true && form.active && (!alert || !alert.active);

  const needsAccount = device && form.conditions.some((c) => c.kind !== "price") ? "Device alerts watch the price only. Sign in to run indicator rules on the server." : null;
  const problems = [
    isChartsOnly(form.symbol) ? CHARTS_ONLY_NOTE : !SYMBOL_RE.test(form.symbol) && "Enter a symbol such as BTCUSDT",
    ...form.conditions.map(conditionProblem),
    needsAccount,
    form.expiresAt != null && form.expiresAt <= Date.now() && "The expiry is in the past",
  ].filter((p): p is string => Boolean(p));

  async function submit(e: FormEvent | { preventDefault(): void }, paused = false) {
    e.preventDefault();
    if (problems.length > 0 || saving) {
      setError(problems[0] ?? null);
      return;
    }
    setSaving(true);
    setError(null);
    const input: AlertInput = {
      ...form,
      name: form.name.trim() || defaultName(form),
      message: form.message?.trim() || null,
      ...(paused ? { active: false } : {}),
    };
    try {
      if (device) {
        ws.alerts.saveLocal(localFromInput(input, { id: local?.id ?? uid(), createdAt: local?.createdAt ?? Date.now(), refPrice: livePrice, keep: local }));
        ws.notify({ kind: "fill", title: local ? "Alert updated" : "Alert set", body: `${input.name}. Checked on this device while Depthbeam is open.` });
      } else {
        if (alert) await updateServerAlert(alert.id, input);
        else await createServerAlert(input);
        ws.notify({
          kind: "fill",
          title: alert ? "Alert updated" : paused ? "Alert saved, paused" : "Alert set",
          body: paused ? `${input.name}. Switch it on from the Alerts list when there's room.` : `${input.name}. It runs on the server, even when this tab is closed.`,
        });
      }
      close();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  const editing = alert != null || local != null;

  return (
    <form className={s.form} onSubmit={(e) => void submit(e)} noValidate>
      {device && (
        <p className={s.notice} role="note">
          Saved in this browser and checked against the live price while Depthbeam is open. Sign in to run alerts on the server with the tab
          closed, add indicator rules and get them by push, Telegram, webhook or email.
        </p>
      )}

      <div className={s.grid2}>
        <span className={s.stack}>
          <label className={s.label} htmlFor={ids.symbol}>
            Symbol
          </label>
          <input
            id={ids.symbol}
            className="input"
            value={form.symbol}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={!SYMBOL_RE.test(form.symbol)}
            onChange={(e) => patch({ symbol: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })}
          />
        </span>
        <span className={s.stack}>
          <label className={s.label} htmlFor={ids.interval}>
            Timeframe
          </label>
          <select id={ids.interval} className={`input ${s.select}`} value={form.interval} onChange={(e) => patch({ interval: e.target.value as Interval })}>
            {TIMEFRAMES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </span>
      </div>

      <fieldset className={s.group}>
        <legend>Rules</legend>
        {needsAccount && (
          // A rule handed over from elsewhere (e.g. a strategy's entry rule) that device alerts can't watch.
          <p className={s.notice} role="alert">
            {needsAccount}{" "}
            <button type="button" className="btn small" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn, { mode: "signin" })}>
              Sign in
            </button>
          </p>
        )}
        {form.conditions.map((c, i) => (
          <ConditionRow
            key={i}
            index={i}
            condition={c}
            price={price ?? livePrice}
            priceOnly={device}
            onChange={(next) => setConditions(form.conditions.map((x, j) => (j === i ? next : x)))}
            onRemove={form.conditions.length > 1 ? () => setConditions(form.conditions.filter((_, j) => j !== i)) : undefined}
          />
        ))}
        <div className={s.toolbar}>
          <p className={s.hint} id={ids.ruleLimit} aria-live="polite">
            {full
              ? `That's the most one alert can hold (${MAX_CONDITIONS} rules). Remove one to add another, or split them over two alerts.`
              : form.conditions.length > 1
                ? "It fires only when every rule holds at the same time."
                : "Add another rule to require both at once."}
          </p>
          <button
            type="button"
            className="btn small"
            disabled={full}
            aria-describedby={full ? ids.ruleLimit : undefined}
            onClick={() => setConditions([...form.conditions, defaultCondition(device ? "price" : "rsi", price ?? livePrice)])}
          >
            <AlertIcon name="plus" size={14} /> And also…
          </button>
        </div>
      </fieldset>

      <fieldset className={s.group}>
        <legend>Fires</legend>
        <div className={`seg ${s.segWrap}`} role="group" aria-label="Fires">
          {FIRE_MODES.map((m) => {
            const allowed = modes.includes(m);
            return (
              <button
                key={m}
                type="button"
                className={mode === m ? "on" : ""}
                aria-pressed={mode === m}
                disabled={!allowed}
                title={allowed ? undefined : device ? "Device alerts are checked on each live tick" : "Indicator rules are checked when a candle closes"}
                onClick={() => patch(fireModePatch(m, form))}
              >
                {FIRE_LABEL[m]}
              </button>
            );
          })}
        </div>
        <p className={s.hint}>
          {(device && DEVICE_HINT[mode]) || FIRE_HINT[mode]}
          {!device && modes.length < FIRE_MODES.length && " Indicator and % move rules are checked when a candle closes, so they never fire on a candle that later changes."}
        </p>
        <div className={s.grid2}>
          {mode === "every_tick" && (
            <span className={s.stack}>
              <label className={s.label} htmlFor={ids.cooldown}>
                Cooldown
              </label>
              <select id={ids.cooldown} className={`input ${s.select}`} value={form.cooldownSec} onChange={(e) => patch({ cooldownSec: Number(e.target.value) })}>
                {COOLDOWNS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </span>
          )}
          <span className={s.stack}>
            <label className={s.label} htmlFor={ids.expiry}>
              Expires
            </label>
            <select
              id={ids.expiry}
              className={`input ${s.select}`}
              value={expiryMode}
              onChange={(e) => {
                const next = e.target.value;
                setExpiryMode(next);
                const preset = EXPIRY_PRESETS.find(([k]) => k === next);
                if (preset) patch({ expiresAt: preset[2] == null ? null : Date.now() + preset[2] });
                else patch({ expiresAt: form.expiresAt ?? Date.now() + 7 * 86_400_000 });
              }}
            >
              {EXPIRY_PRESETS.map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
              <option value="custom">On a date…</option>
            </select>
          </span>
        </div>
        {expiryMode === "custom" && form.expiresAt != null && (
          <span className={s.stack}>
            <label className={s.label} htmlFor={ids.expiryAt}>
              Expiry date and time
            </label>
            <input
              id={ids.expiryAt}
              className="input"
              type="datetime-local"
              value={toLocalInput(form.expiresAt)}
              min={toLocalInput(Date.now())}
              onChange={(e) => {
                const ms = new Date(e.target.value).getTime();
                if (Number.isFinite(ms)) patch({ expiresAt: ms });
              }}
            />
          </span>
        )}
      </fieldset>

      <fieldset className={s.group}>
        <legend>Notify me</legend>
        {!device && (
          <>
            <div className={s.checks}>
              {CHANNELS.map((c) => {
                const off = available ? !available[c] : c !== "push";
                return (
                  <label key={c} className={s.checkCard}>
                    <input
                      type="checkbox"
                      checked={form.channels.includes(c)}
                      disabled={off && !form.channels.includes(c)}
                      onChange={(e) => patch({ channels: e.target.checked ? [...form.channels, c] : form.channels.filter((x) => x !== c) })}
                    />
                    <span>
                      {CHANNEL_LABEL[c]}
                      {off && <small>{c === "webhook" ? "Pro plan" : "Not set up on this server"}</small>}
                    </span>
                  </label>
                );
              })}
            </div>
            <p className={s.hint}>Set up channels with the Channels button at the top of the Alerts panel. Every firing is also kept in History.</p>
          </>
        )}
        <span className={s.label}>{device ? "On this device" : "While Depthbeam is open"}</span>
        <div className={s.checks}>
          <label className={s.checkCard}>
            <input type="checkbox" checked={form.toast ?? true} onChange={(e) => patch({ toast: e.target.checked })} />
            <span>
              Pop-up in the app
              <small>A toast in the corner when it fires</small>
            </span>
          </label>
          <label className={s.checkCard}>
            <input type="checkbox" checked={form.sound ?? true} onChange={(e) => patch({ sound: e.target.checked })} />
            <span>
              Chime
              <small>Respects quiet hours in Settings</small>
            </span>
          </label>
        </div>
        {device && <p className={s.hint}>With browser notifications turned on (Alerts panel), a notification also shows while this tab is in the background.</p>}
      </fieldset>

      <span className={s.stack}>
        <label className={s.label} htmlFor={ids.name}>
          Name (optional)
        </label>
        <input id={ids.name} className="input" maxLength={80} value={form.name} placeholder={defaultName(form)} onChange={(e) => patch({ name: e.target.value })} />
      </span>
      <span className={s.stack}>
        <label className={s.label} htmlFor={ids.message}>
          Message (optional)
        </label>
        <textarea
          ref={messageRef}
          id={ids.message}
          className={`input ${s.textarea}`}
          maxLength={500}
          value={form.message ?? ""}
          placeholder="e.g. {symbol} broke out at {price}"
          aria-describedby={ids.messageHint}
          onChange={(e) => patch({ message: e.target.value })}
        />
        <div className={s.tokens} role="group" aria-label="Insert a value into the message">
          {MESSAGE_TOKENS.map((t) => (
            <button key={t} type="button" className={s.token} onClick={() => addToken(t)} aria-label={`Insert ${t}: ${TOKEN_HINT[t]}`} title={TOKEN_HINT[t]}>
              {`{${t}}`}
            </button>
          ))}
        </div>
        <p id={ids.messageHint} className={s.hint}>
          Click a value to put it at the cursor; it is filled in when the alert fires. Leave the message empty to send the rule readings.
          {!device && " A message written as JSON goes out as JSON to a webhook set to send the message."}
        </p>
        {preview && (
          <div className={s.preview} aria-live="polite">
            <span className={s.label}>
              Preview{livePrice != null ? " at the last price" : " with a sample price"}
              {isJsonText(preview) ? " · valid JSON" : ""}
            </span>
            <span className={s.previewText}>{preview}</span>
          </div>
        )}
      </span>

      <div aria-live="polite">{error && <p className={s.error}>{error}</p>}</div>

      <div className={s.footer}>
        {quota && (
          <p id={ids.quota} className={`${s.quota} ${saveDisabledByQuota ? s.quotaFull : ""} num`} aria-live="polite">
            {quota.text}
          </p>
        )}
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        {saveDisabledByQuota ? (
          <button type="button" className="btn primary" disabled={saving} aria-describedby={ids.quota} onClick={(e) => void submit(e, true)}>
            {saving ? "Saving…" : "Save paused"}
          </button>
        ) : (
          <button type="submit" className="btn primary" disabled={saving}>
            {saving ? "Saving…" : editing ? "Save changes" : "Set alert"}
          </button>
        )}
      </div>
    </form>
  );
}
