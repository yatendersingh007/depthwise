"use client";

import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { activateByok, deleteByok, fetchByok, saveByok, setByokAlwaysUse, testByok, type ByokState, type ProviderOption, type SavedKey } from "@/features/ai-analyst/api";
import { checkProviderForm, CUSTOM_PROVIDER, filterModels, formFor, keyRequired, providerInitials, type ProviderForm } from "@/features/ai-analyst/byok";
import { useAuth } from "@/hooks/useAuth";
import { ApiError } from "@/lib/api";
import { toFormError } from "../api";
import { SettingsCard, SignInPrompt, SwitchRow } from "./parts";
import styles from "../account.module.css";

type Load = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; state: ByokState };
type Status = { kind: "idle" } | { kind: "busy"; action: "test" | "save" | "switch" | "remove" | "toggle" } | { kind: "done"; message: string } | { kind: "warn"; message: string } | { kind: "error"; message: string };

/** The server's own words for key errors (rejected, couldn't check, too many changes); generic text otherwise. */
const keyError = (err: unknown) => (err instanceof ApiError && typeof (err.body as { error?: unknown } | undefined)?.error === "string" ? err.message : toFormError(err).message);

const day = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null);

/** Shown when the server is older than the multi-provider settings (it describes Anthropic only). */
const FALLBACK_PROVIDERS: ProviderOption[] = [
  { id: "anthropic", label: "Anthropic", kind: "anthropic", baseUrl: null, keysUrl: "https://console.anthropic.com/settings/keys", keyPlaceholder: "sk-ant-…", modelExample: null, help: null },
];

/** Settings → AI: the user's own key for an AI provider, used on top of the plan's monthly AI credits. */
export default function AiKeyTab() {
  const auth = useAuth();
  if (auth.status === "loading") return <div className={`skeleton ${styles.cardSkeleton}`} aria-busy="true" />;
  if (!auth.user) return <SignInPrompt what="add your own AI provider key" />;
  return (
    <div className={styles.setStack}>
      <ProviderCard />
    </div>
  );
}

function ProviderCard() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [selected, setSelected] = useState<string | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      setLoad({ kind: "ready", state: await fetchByok(signal) });
    } catch (err) {
      if (!signal?.aborted) setLoad({ kind: "error", message: toFormError(err).message });
    }
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    void refresh(ctrl.signal);
    return () => ctrl.abort();
  }, [refresh]);

  const description = "Your plan includes monthly AI credits. Add your own key for an AI provider to keep asking once they run out, or to answer with a model you choose.";

  if (load.kind === "loading") return <div className={`skeleton ${styles.cardSkeleton}`} aria-busy="true" />;
  if (load.kind === "error") {
    return (
      <SettingsCard title="AI provider" description={description} icon="key">
        <div className={styles.formFoot}>
          <span className={styles.formError} role="alert">
            {load.message}
          </span>
          <button className="btn small" onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      </SettingsCard>
    );
  }

  const s = load.state;
  const providers = s.providers?.length ? s.providers : FALLBACK_PROVIDERS;
  const saved = s.saved ?? [];
  const current = selected ?? s.provider ?? saved[0]?.provider ?? providers[0].id;
  const preset = providers.find((p) => p.id === current) ?? providers[0];
  const busy = status.kind === "busy";

  const run = async (action: Extract<Status, { kind: "busy" }>["action"], fn: () => Promise<Status | void>) => {
    setStatus({ kind: "busy", action });
    try {
      setStatus((await fn()) ?? { kind: "idle" });
    } catch (err) {
      setStatus({ kind: "error", message: keyError(err) });
    }
  };

  return (
    <SettingsCard title="AI provider" description={description} icon="key">
      <p className={styles.muted}>
        Questions answered with your key are billed by that provider directly to your account and don&apos;t use plan credits. Your question and the chart
        context (symbol, timeframe, the bars you selected or see, and your indicator names) are sent to the provider you choose, and its own data policy
        applies. Keys are stored encrypted and are never shown again after you save them.
      </p>

      {!s.available ? (
        <p className={styles.muted}>Saving your own key isn&apos;t available on this server yet.</p>
      ) : (
        <>
          {saved.length > 0 && (
            <div className={styles.inlineForm}>
              <ul className={styles.savedKeys} aria-label="Your saved keys">
                {saved.map((k) => (
                  <SavedRow
                    key={k.provider}
                    k={k}
                    busy={busy}
                    onUse={() =>
                      void run("switch", async () => {
                        setLoad({ kind: "ready", state: await activateByok(k.provider) });
                        return { kind: "done", message: `Answers with your key now use ${k.label}.` };
                      })
                    }
                    onEdit={() => {
                      setSelected(k.provider);
                      setStatus({ kind: "idle" });
                    }}
                  />
                ))}
              </ul>
              <SwitchRow
                label="Always use my key"
                description="Use your active key even while plan credits remain. Otherwise it is used only after they run out."
                checked={s.alwaysUse}
                disabled={busy}
                onChange={(on) =>
                  void run("toggle", async () => {
                    setLoad({ kind: "ready", state: await setByokAlwaysUse(on) });
                  })
                }
              />
            </div>
          )}

          <div className={styles.providerGrid} role="radiogroup" aria-label="AI provider">
            {providers.map((p) => {
              const isSaved = saved.some((k) => k.provider === p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  role="radio"
                  aria-checked={p.id === preset.id}
                  className={styles.providerChip}
                  onClick={() => {
                    setSelected(p.id);
                    setStatus({ kind: "idle" });
                  }}
                >
                  <span className={styles.providerMark} aria-hidden>
                    {providerInitials(p.label)}
                  </span>
                  <span className={styles.providerName}>{p.label}</span>
                  {isSaved && <span className={styles.providerSaved}>saved</span>}
                </button>
              );
            })}
          </div>

          <ProviderFormView
            key={preset.id}
            preset={preset}
            saved={saved.find((k) => k.provider === preset.id)}
            busy={busy}
            status={status}
            run={run}
            onSaved={(next) => setLoad({ kind: "ready", state: next })}
            onRemoved={async () => {
              await refresh();
            }}
          />
        </>
      )}
      <span className={status.kind === "error" ? styles.formError : status.kind === "warn" ? styles.formWarn : styles.formOk} role="status" aria-live="polite">
        {(status.kind === "done" || status.kind === "error" || status.kind === "warn") && status.message}
      </span>
    </SettingsCard>
  );
}

function SavedRow({ k, busy, onUse, onEdit }: { k: SavedKey; busy: boolean; onUse: () => void; onEdit: () => void }) {
  return (
    <li className={styles.savedKey}>
      <span className={styles.providerMark} aria-hidden>
        {providerInitials(k.label)}
      </span>
      <span className={styles.savedKeyText}>
        <strong>
          {k.label} {k.active && <span className="badge badge-accent">Active</span>}
        </strong>
        <small>
          Key <span className="num">••••{k.last4}</span> · {k.model ? <span className="num">{k.model}</span> : "analyst's default model"} · added {day(k.addedAt)} ·{" "}
          {k.lastUsedAt ? `last used ${day(k.lastUsedAt)}` : "not used yet"}
        </small>
        {k.lastError && (
          <small className={styles.formError}>
            Last problem{k.lastErrorAt ? ` (${day(k.lastErrorAt)})` : ""}: {k.lastError}
          </small>
        )}
      </span>
      <span className={styles.btnRow}>
        <button className="btn small" onClick={onEdit} disabled={busy}>
          Edit
        </button>
        {!k.active && (
          <button className="btn small" onClick={onUse} disabled={busy}>
            Use this
          </button>
        )}
      </span>
    </li>
  );
}

function ProviderFormView({
  preset,
  saved,
  busy,
  status,
  run,
  onSaved,
  onRemoved,
}: {
  preset: ProviderOption;
  saved: SavedKey | undefined;
  busy: boolean;
  status: Status;
  run: (action: Extract<Status, { kind: "busy" }>["action"], fn: () => Promise<Status | void>) => Promise<void>;
  onSaved: (s: ByokState) => void;
  onRemoved: () => Promise<void>;
}) {
  const uid = useId();
  const [form, setForm] = useState<ProviderForm>(() => formFor(preset.id, saved));
  const [models, setModels] = useState<string[] | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const set = (patch: Partial<ProviderForm>) => setForm((f) => ({ ...f, ...patch }));
  const needKey = keyRequired(form, saved);
  const custom = preset.id === CUSTOM_PROVIDER;
  const anthropic = preset.kind === "anthropic";
  const action = status.kind === "busy" ? status.action : null;
  const suggestions = models ? filterModels(models, form.model, 200) : [];

  const test = () => {
    const checked = checkProviderForm(form, preset, saved, false);
    if (!checked.ok) return void run("test", async () => ({ kind: "error", message: checked.error }));
    void run("test", async () => {
      const result = await testByok(checked.body);
      setModels(result.models);
      if (result.warning) return { kind: "warn", message: result.warning };
      return {
        kind: "done",
        message: result.models
          ? `Connected to ${preset.label}. ${result.models.length} model${result.models.length === 1 ? "" : "s"} available: pick one below.`
          : `Connected to ${preset.label}.`,
      };
    });
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const checked = checkProviderForm(form, preset, saved, true);
    if (!checked.ok) return void run("save", async () => ({ kind: "error", message: checked.error }));
    void run("save", async () => {
      const next = await saveByok(checked.body);
      if (next.models) setModels(next.models);
      // The key is not kept in the page once the server has it.
      set({ apiKey: "" });
      onSaved(next);
      return { kind: "done", message: checked.body.apiKey ? `Key checked with ${preset.label} and saved. It is now your active provider.` : "Saved." };
    });
  };

  const remove = () =>
    void run("remove", async () => {
      await deleteByok(preset.id);
      setConfirmRemove(false);
      setForm(formFor(preset.id, undefined));
      setModels(null);
      await onRemoved();
      return { kind: "done", message: `${preset.label} key removed.` };
    });

  return (
    <form className={styles.inlineForm} onSubmit={save} aria-label={`${preset.label} key`}>
      {preset.help && <p className={styles.muted}>{preset.help}</p>}
      {custom && (
        <label className={styles.stackField}>
          <span>Base URL</span>
          <input
            className="input"
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://api.example.com/v1"
            value={form.baseUrl}
            onChange={(e) => set({ baseUrl: e.target.value })}
          />
          <small>The address before /chat/completions. https only; private and local network addresses are refused.</small>
        </label>
      )}
      <label className={styles.stackField}>
        <span>{preset.label} API key</span>
        <input
          className="input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={saved && !needKey ? `Saved ••••${saved.last4}. Paste a new key to replace it` : preset.keyPlaceholder}
          value={form.apiKey}
          onChange={(e) => set({ apiKey: e.target.value })}
        />
        <small>
          We check it with {preset.label} before saving it.
          {preset.keysUrl && (
            <>
              {" "}
              <a href={preset.keysUrl} target="_blank" rel="noopener noreferrer">
                Create or manage {preset.label} keys
              </a>
              .
            </>
          )}
        </small>
      </label>
      <label className={styles.stackField}>
        <span>Model</span>
        <input
          className="input"
          type="text"
          autoComplete="off"
          spellCheck={false}
          list={models?.length ? `${uid}-models` : undefined}
          placeholder={anthropic ? "Analyst's default model" : (preset.modelExample ?? "model-id")}
          value={form.model}
          onChange={(e) => set({ model: e.target.value })}
        />
        {models && models.length > 0 && (
          <datalist id={`${uid}-models`}>
            {suggestions.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        )}
        <small>
          {models && models.length > 0
            ? `Type to search the ${models.length} model${models.length === 1 ? "" : "s"} your key can use.`
            : models
              ? "This provider doesn't list its models: type the model id."
              : anthropic
                ? "Leave empty for the analyst's default, or test the connection to pick one of your key's models."
                : "Test the connection to load your key's models, or type a model id."}
        </small>
      </label>
      <div className={styles.formFoot}>
        {saved ? (
          !confirmRemove ? (
            <button type="button" className="btn small" onClick={() => setConfirmRemove(true)} disabled={busy}>
              Remove key
            </button>
          ) : (
            <span className={styles.btnRow}>
              <button type="button" className="btn small" onClick={() => setConfirmRemove(false)} disabled={busy}>
                Keep it
              </button>
              <button type="button" className={`btn small ${styles.dangerBtn}`} onClick={remove} disabled={busy}>
                {action === "remove" ? "Removing…" : `Remove ${preset.label} key`}
              </button>
            </span>
          )
        ) : (
          <span />
        )}
        <span className={styles.btnRow}>
          <button type="button" className="btn small" onClick={test} disabled={busy || (needKey && !form.apiKey.trim())}>
            {action === "test" ? "Testing…" : "Test connection"}
          </button>
          <button type="submit" className="btn primary small" disabled={busy || (needKey && !form.apiKey.trim())}>
            {action === "save" ? "Checking…" : form.apiKey.trim() || !saved ? "Save key" : "Save"}
          </button>
        </span>
      </div>
    </form>
  );
}
