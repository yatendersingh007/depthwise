"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { formatPrice } from "@/lib/format";
import type { OverlayProps } from "@/lib/registry";
import { intervalLabel, TIMEFRAMES, type Interval } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { ConditionRow, conditionProblem } from "./ConditionRow";
import {
  CHANNEL_LABEL,
  defaultCondition,
  defaultName,
  FIRE_HINT,
  FIRE_LABEL,
  FIRE_MODES,
  fireModeFields,
  fireModePatch,
  fireModeOf,
  insertToken,
  MESSAGE_TOKENS,
  newAlertInput,
  previewMessage,
  type MessageToken,
} from "./describe";
import { AlertIcon } from "./icons";
import { createServerAlert, errorMessage, loadAlerts, updateServerAlert, useServerAlerts } from "./store";
import { CHANNELS, MAX_CONDITIONS, type AlertInput, type Condition, type ServerAlert } from "./types";
import s from "./alerts.module.css";

export const EDITOR_OVERLAY_ID = "server-alert-editor";

/** What `openOverlay(EDITOR_OVERLAY_ID, data)` takes: an alert to edit, or a draft for a new one. */
export interface EditorData {
  alert?: ServerAlert;
  draft?: AlertInput;
  /** Current price, to prefill new price conditions. */
  price?: number | null;
  /** Sheet title (read by OverlayHost), e.g. "New alert · BTCUSDT · 1h". */
  overlayTitle?: string;
}

/** The editor sheet's title for a new or existing alert. */
export const editorTitle = (a: Pick<AlertInput, "symbol" | "interval">, editing: boolean) =>
  `${editing ? "Edit alert" : "New alert"} · ${a.symbol} · ${intervalLabel(a.interval)}`;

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

/** "YYYY-MM-DDTHH:mm" in local time, for <input type="datetime-local">. */
function toLocalInput(ms: number) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
}

export default function AlertEditor({ data, close }: OverlayProps) {
  const ws = useWorkspace();
  const { alert, draft, price = null } = (data ?? {}) as EditorData;
  const { available, phase } = useServerAlerts();
  const [form, setForm] = useState<AlertInput>(() => alert ?? draft ?? newAlertInput(ws.symbol, ws.interval, price));
  const [expiryMode, setExpiryMode] = useState(form.expiresAt == null ? "never" : "custom");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { name: useId(), symbol: useId(), interval: useId(), cooldown: useId(), expiry: useId(), expiryAt: useId(), message: useId(), messageHint: useId(), condLimit: useId() };

  useEffect(() => {
    if (phase === "idle") void loadAlerts();
  }, [phase]);

  const patch = (p: Partial<AlertInput>) => setForm((f) => ({ ...f, ...p }));
  const mode = fireModeOf(form);
  // "Once" checks price-only alerts live and indicator alerts on candle close, so re-derive it as conditions change.
  const setConditions = (conditions: Condition[]) => patch(mode === "once" ? { conditions, ...fireModeFields("once", { ...form, conditions }) } : { conditions });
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
  const preview = form.message?.trim()
    ? previewMessage(form.message, { symbol: form.symbol || "BTCUSDT", price: price != null ? formatPrice(price) : "64,250.5", interval: form.interval, time: "2026-01-15 14:30 UTC" })
    : null;

  const problems = [
    !SYMBOL_RE.test(form.symbol) && "Enter a symbol such as BTCUSDT",
    ...form.conditions.map(conditionProblem),
    form.expiresAt != null && form.expiresAt <= Date.now() && "The expiry is in the past",
  ].filter((p): p is string => Boolean(p));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (problems.length > 0 || saving) {
      setError(problems[0] ?? null);
      return;
    }
    setSaving(true);
    setError(null);
    const input: AlertInput = { ...form, name: form.name.trim() || defaultName(form), message: form.message?.trim() || null };
    try {
      if (alert) await updateServerAlert(alert.id, input);
      else await createServerAlert(input);
      ws.notify({ kind: "fill", title: alert ? "Alert updated" : "Alert created", body: `${input.name}. It runs on the server, even when this tab is closed.` });
      close();
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  }

  return (
    <form className={s.form} onSubmit={submit} noValidate>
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
        <legend>Conditions</legend>
        {form.conditions.map((c, i) => (
          <div key={i} className={s.stack}>
            {i > 0 && (
              <span className={s.and} aria-hidden>
                AND
              </span>
            )}
            <ConditionRow
              index={i}
              condition={c}
              price={price}
              onChange={(next) => setConditions(form.conditions.map((x, j) => (j === i ? next : x)))}
              onRemove={form.conditions.length > 1 ? () => setConditions(form.conditions.filter((_, j) => j !== i)) : undefined}
            />
          </div>
        ))}
        <div className={s.toolbar}>
          <p className={s.hint} id={ids.condLimit} aria-live="polite">
            {full
              ? `That's the most an alert can hold (${MAX_CONDITIONS}). Remove one to add another, or split them over two alerts.`
              : form.conditions.length > 1
                ? "All conditions must be true at the same time."
                : "Add more to require several at once."}
          </p>
          <button
            type="button"
            className="btn small"
            disabled={full}
            aria-describedby={full ? ids.condLimit : undefined}
            onClick={() => setConditions([...form.conditions, defaultCondition("rsi", price)])}
          >
            <AlertIcon name="plus" size={14} /> Add condition
          </button>
        </div>
      </fieldset>

      <fieldset className={s.group}>
        <legend>Fires</legend>
        <div className={`seg ${s.segWrap}`} role="group" aria-label="Fires">
          {FIRE_MODES.map((m) => (
            <button key={m} type="button" className={mode === m ? "on" : ""} aria-pressed={mode === m} onClick={() => patch(fireModePatch(m, form))}>
              {FIRE_LABEL[m]}
            </button>
          ))}
        </div>
        <p className={s.hint}>{FIRE_HINT[mode]}</p>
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
                const mode = e.target.value;
                setExpiryMode(mode);
                const preset = EXPIRY_PRESETS.find(([k]) => k === mode);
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
        <legend>Notify me by</legend>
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
        <p className={s.hint}>Every firing is also kept in History and shown here while the app is open. Set up channels with the Channels button at the top of the Alerts panel.</p>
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
            <button key={t} type="button" className={s.token} onClick={() => addToken(t)} aria-label={`Insert ${t}`}>
              {`{${t}}`}
            </button>
          ))}
        </div>
        <p id={ids.messageHint} className={s.hint}>
          The values are filled in when the alert fires; the time is in UTC. Leave it empty to send the condition readings.
        </p>
        {preview && (
          <p className={s.preview} aria-live="polite">
            <span className={s.label}>Preview</span> {preview}
          </p>
        )}
      </span>

      <div aria-live="polite">{error && <p className={s.error}>{error}</p>}</div>

      <div className={s.footer}>
        <button type="button" className="btn" onClick={close}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={saving}>
          {saving ? "Saving…" : alert ? "Save changes" : "Create alert"}
        </button>
      </div>
    </form>
  );
}
