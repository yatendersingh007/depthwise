"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type FocusEvent, type FormEvent, type KeyboardEvent, type RefObject } from "react";
import {
  activateByok,
  deleteByok,
  fetchByok,
  saveByok,
  setByokAlwaysUse,
  testByok,
  updateByokChoice,
  type ByokInput,
  type ByokState,
  type ModelInfo,
  type ProviderOption,
  type SavedKey,
} from "@/features/ai-analyst/api";
import {
  checkProviderForm,
  CUSTOM_PROVIDER,
  defaultEffortHint,
  effortLabel,
  effortOptions,
  formFor,
  keyRequired,
  matchModels,
  modelInfoText,
  providerInitials,
  savedChoiceText,
  vendorCounts,
  type ProviderForm,
} from "@/features/ai-analyst/byok";
import ConnectOpenRouter from "@/features/ai-analyst/ConnectOpenRouter";
import { useAuth } from "@/hooks/useAuth";
import { ApiError } from "@/lib/api";
import { toFormError } from "../api";
import { SettingsCard, SignInPrompt, SwitchRow } from "./parts";
import styles from "../account.module.css";

type Load = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; state: ByokState };
type Status = { kind: "idle" } | { kind: "busy"; action: "test" | "save" | "switch" | "remove" | "toggle" } | { kind: "done"; message: string } | { kind: "warn"; message: string } | { kind: "error"; message: string };
type Run = (action: Extract<Status, { kind: "busy" }>["action"], fn: () => Promise<Status | void>) => Promise<void>;

/** A key's model list: not loaded yet, none (the provider has no models endpoint: type an id), or the list. */
type Catalog = { kind: "unknown" } | { kind: "none" } | { kind: "list"; models: string[]; info: Record<string, ModelInfo> };
const UNKNOWN: Catalog = { kind: "unknown" };

/** Models drawn at once in the picker; typing narrows the rest. */
const VISIBLE_MODELS = 100;

/** The server's own words for key errors (rejected, couldn't check, too many changes); generic text otherwise. */
const keyError = (err: unknown) => (err instanceof ApiError && typeof (err.body as { error?: unknown } | undefined)?.error === "string" ? err.message : toFormError(err).message);
const errorCode = (err: unknown) => (err instanceof ApiError ? (err.body as { code?: unknown } | undefined)?.code : undefined);

const day = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null);
const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;

/** Shown when the server is older than the multi-provider settings (it describes Anthropic only). */
const FALLBACK_PROVIDERS: ProviderOption[] = [
  { id: "anthropic", label: "Anthropic", kind: "anthropic", baseUrl: null, keysUrl: "https://console.anthropic.com/settings/keys", keyPlaceholder: "sk-ant-…", modelExample: null, help: null },
];

/** Settings → AI: the user's own key for an AI provider. Each account gets one free answer; after that its own key answers. */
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
  // Model lists fetched this visit, per provider: "Edit" doesn't spend another key check.
  const [catalogs, setCatalogs] = useState<Record<string, Catalog>>({});
  // "Edit" on a saved key: open its form, load its models with the saved key, focus the model picker.
  const [editing, setEditing] = useState<{ provider: string; n: number } | null>(null);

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

  const description = "Every account gets one free AI answer. After that, connect your own AI account or add a key for a provider to keep asking, and choose the model and effort.";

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

  const run: Run = async (action, fn) => {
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
        Questions answered with your key are billed by that provider directly to your account. Your question and the chart
        context (symbol, timeframe, the bars you selected or see, and your indicator names) are sent to the provider you choose, and its own data policy
        applies. Keys are stored encrypted and are never shown again after you save them.
      </p>

      {!s.available ? (
        <p className={styles.muted}>Saving your own key isn&apos;t available on this server yet.</p>
      ) : (
        <>
          <div className={styles.connectRow}>
            <ConnectOpenRouter />
            <span className={styles.muted}>One click, no key to copy. You pay OpenRouter directly and can revoke access there at any time.</span>
          </div>
          {saved.length > 0 && (
            <div className={styles.inlineForm}>
              <ul className={styles.savedKeys} aria-label="Your saved keys">
                {saved.map((k) => (
                  <SavedRow
                    key={k.provider}
                    k={k}
                    preset={providers.find((p) => p.id === k.provider)}
                    busy={busy}
                    onUse={() =>
                      void run("switch", async () => {
                        setLoad({ kind: "ready", state: await activateByok(k.provider) });
                        return { kind: "done", message: `Answers with your key now use ${k.label}.` };
                      })
                    }
                    onEdit={() => {
                      setSelected(k.provider);
                      setEditing((e) => ({ provider: k.provider, n: (e?.n ?? 0) + 1 }));
                      setStatus({ kind: "idle" });
                    }}
                  />
                ))}
              </ul>
              <SwitchRow
                label="Always use my key"
                description="Use your active key even while your free answer is still there. Otherwise it is used once the free answer is spent."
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
                    setEditing(null);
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
            catalog={catalogs[preset.id] ?? UNKNOWN}
            setCatalog={(c) => setCatalogs((all) => ({ ...all, [preset.id]: c }))}
            editNonce={editing?.provider === preset.id ? editing.n : 0}
            busy={busy}
            status={status}
            run={run}
            onSaved={(next) => setLoad({ kind: "ready", state: next })}
            onRemoved={async () => {
              setCatalogs((all) => ({ ...all, [preset.id]: UNKNOWN }));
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

function SavedRow({ k, preset, busy, onUse, onEdit }: { k: SavedKey; preset: ProviderOption | undefined; busy: boolean; onUse: () => void; onEdit: () => void }) {
  return (
    <li className={styles.savedKey}>
      <span className={styles.providerMark} aria-hidden>
        {providerInitials(k.label)}
      </span>
      <span className={styles.savedKeyText}>
        <strong>
          {k.label} {k.active && <span className="badge badge-accent">Active</span>}
        </strong>
        <span className={styles.savedChoice}>{savedChoiceText(k, preset)}</span>
        <small>
          Key <span className="num">••••{k.last4}</span> · added {day(k.addedAt)} · {k.lastUsedAt ? `last used ${day(k.lastUsedAt)}` : "not used yet"}
        </small>
        {k.lastError && (
          <small className={styles.formError}>
            Last problem{k.lastErrorAt ? ` (${day(k.lastErrorAt)})` : ""}: {k.lastError}
          </small>
        )}
      </span>
      <span className={styles.btnRow}>
        <button className="btn small" onClick={onEdit} disabled={busy} aria-label={`Edit ${k.label} model and effort`}>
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
  catalog,
  setCatalog,
  editNonce,
  busy,
  status,
  run,
  onSaved,
  onRemoved,
}: {
  preset: ProviderOption;
  saved: SavedKey | undefined;
  catalog: Catalog;
  setCatalog: (c: Catalog) => void;
  /** Bumped by "Edit" on this provider's saved key (0 otherwise). */
  editNonce: number;
  busy: boolean;
  status: Status;
  run: Run;
  onSaved: (s: ByokState) => void;
  onRemoved: () => Promise<void>;
}) {
  const uid = useId();
  const [form, setForm] = useState<ProviderForm>(() => formFor(preset.id, saved));
  const [confirmRemove, setConfirmRemove] = useState(false);
  const modelInput = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<ProviderForm>) => setForm((f) => ({ ...f, ...patch }));
  const needKey = keyRequired(form, saved);
  const typedKey = form.apiKey.trim() !== "";
  const custom = preset.id === CUSTOM_PROVIDER;
  const anthropic = preset.kind === "anthropic";
  const action = status.kind === "busy" ? status.action : null;
  const listed = catalog.kind === "list" ? catalog.models : null;
  const modelId = `${uid}-model`;
  const modelHint = `${uid}-model-hint`;

  /** Loads the key's models (the typed key, or the saved one when none is typed); saves nothing. */
  const loadModels = (body: ByokInput, savedKey: boolean) =>
    void run("test", async () => {
      try {
        const result = await testByok(body);
        setCatalog(result.models ? { kind: "list", models: result.models, info: result.modelInfo ?? {} } : { kind: "none" });
        if (result.warning) return { kind: "warn", message: result.warning };
        if (!result.models) return { kind: "done", message: `Connected to ${preset.label}. It doesn't list its models: type the model id.` };
        return {
          kind: "done",
          message: savedKey
            ? `Loaded the ${plural(result.models.length, "model")} your saved ${preset.label} key can use.`
            : `Connected to ${preset.label}. ${plural(result.models.length, "model")} available: pick one below.`,
        };
      } catch (err) {
        // No models endpoint and no model typed yet: the user types the id.
        if (errorCode(err) === "byok_model_required") setCatalog({ kind: "none" });
        throw err;
      }
    });

  const test = () => {
    const checked = checkProviderForm(form, preset, saved, false);
    if (!checked.ok) return void run("test", async () => ({ kind: "error", message: checked.error }));
    loadModels(checked.body, !checked.body.apiKey);
  };

  // "Edit" on the saved key: focus the model picker and load the models with the saved key (once per visit).
  useEffect(() => {
    if (editNonce === 0) return;
    modelInput.current?.focus();
    modelInput.current?.scrollIntoView?.({ block: "center", behavior: "smooth" });
    if (saved && catalog.kind === "unknown" && !busy) test();
    // Runs per "Edit" click only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editNonce]);

  const save = (e: FormEvent) => {
    e.preventDefault();
    const checked = checkProviderForm(form, preset, saved, true, listed);
    if (!checked.ok) return void run("save", async () => ({ kind: "error", message: checked.error }));
    void run("save", async () => {
      if (saved && !checked.body.apiKey) {
        // The saved key, same address: only the model and effort change (no key, no request to the provider).
        const next = await updateByokChoice({ provider: preset.id, model: checked.body.model ?? null, ...("effort" in checked.body ? { effort: checked.body.effort } : {}) });
        onSaved(next);
        const after = next.saved?.find((k) => k.provider === preset.id);
        const choice = after ? savedChoiceText(after, preset) : "Saved";
        return { kind: "done", message: after?.active ? `Saved. ${choice}.` : `Saved. ${choice}. Choose "Use this" above to answer with your ${preset.label} key.` };
      }
      const next = await saveByok(checked.body);
      if (next.models) setCatalog({ kind: "list", models: next.models, info: next.modelInfo ?? {} });
      // The key is not kept in the page once the server has it.
      set({ apiKey: "" });
      onSaved(next);
      return { kind: "done", message: `Key checked with ${preset.label} and saved. It is now your active provider.` };
    });
  };

  const remove = () =>
    void run("remove", async () => {
      await deleteByok(preset.id);
      setConfirmRemove(false);
      setForm(formFor(preset.id, undefined));
      await onRemoved();
      return { kind: "done", message: `${preset.label} key removed.` };
    });

  const hint =
    catalog.kind === "list"
      ? catalog.models.length > 0
        ? `Only models your key lists can be used. Type to filter, use the arrow keys to move and Enter to pick.`
        : `${preset.label} listed no models for this key.`
      : catalog.kind === "none"
        ? "This provider doesn't list its models: type the model id exactly as it writes it."
        : anthropic
          ? `Leave empty for the analyst's default, or ${saved && !typedKey ? "load models" : "test the connection"} to pick one of your key's models.`
          : saved && !typedKey
            ? "Load models to pick one from your key's list."
            : "Test the connection to load your key's models.";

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
          {saved && !needKey ? "Leave empty to keep your saved key: model and effort can change without it." : `We check it with ${preset.label} before saving it.`}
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

      <div className={styles.stackField}>
        <label htmlFor={modelId} className={styles.fieldLabel}>
          Model
        </label>
        {catalog.kind === "list" && catalog.models.length > 0 ? (
          <ModelCombobox
            id={modelId}
            inputRef={modelInput}
            describedBy={modelHint}
            models={catalog.models}
            info={catalog.info}
            value={form.model}
            onChange={(model) => set({ model })}
            defaultLabel={anthropic ? "Analyst's default model" : null}
          />
        ) : (
          <input
            ref={modelInput}
            id={modelId}
            className="input"
            type="text"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={modelHint}
            placeholder={anthropic ? "Analyst's default model" : (preset.modelExample ?? "model-id")}
            value={form.model}
            onChange={(e) => set({ model: e.target.value })}
          />
        )}
        <small id={modelHint}>{hint}</small>
      </div>

      <EffortControl preset={preset} value={form.effort} onChange={(effort) => set({ effort })} modelInfo={catalog.kind === "list" ? catalog.info[form.model] : undefined} />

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
          <button type="button" className="btn small" onClick={test} disabled={busy || (needKey && !typedKey)}>
            {action === "test" ? "Loading…" : saved && !needKey && !typedKey ? "Load models" : "Test connection"}
          </button>
          <button type="submit" className="btn primary small" disabled={busy || (needKey && !typedKey)}>
            {action === "save" ? "Saving…" : typedKey || !saved ? "Save key" : "Save changes"}
          </button>
        </span>
      </div>
    </form>
  );
}

/**
 * Searchable model list (ARIA combobox + listbox): type to filter, arrow keys to move, Enter to pick,
 * Esc to close. Only listed models can be chosen. A maker filter appears for lists of "maker/model"
 * ids (OpenRouter); each row shows context and price when the provider gives them.
 */
function ModelCombobox({
  id,
  inputRef,
  describedBy,
  models,
  info,
  value,
  onChange,
  defaultLabel,
}: {
  id: string;
  inputRef: RefObject<HTMLInputElement | null>;
  describedBy: string;
  models: string[];
  info: Record<string, ModelInfo>;
  value: string;
  onChange: (model: string) => void;
  /** A first "default model" choice (value ""), for providers where no model means the analyst's own. */
  defaultLabel: string | null;
}) {
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [vendor, setVendor] = useState("");
  const [active, setActive] = useState(-1);
  const listId = `${id}-list`;
  const optionId = (i: number) => `${id}-opt-${i}`;
  const vendors = useMemo(() => vendorCounts(models), [models]);
  const query = text === value ? "" : text;
  const matches = useMemo(() => matchModels(models, query, vendor || null), [models, query, vendor]);
  const options = [...(defaultLabel && !query ? [{ value: "", label: defaultLabel }] : []), ...matches.slice(0, VISIBLE_MODELS).map((m) => ({ value: m, label: m }))];

  // A value changed from outside (reset after removing a key) shows in the field.
  useEffect(() => setText(value), [value]);
  useEffect(() => {
    if (open && active >= 0) document.getElementById(optionId(active))?.scrollIntoView?.({ block: "nearest" });
    // optionId only depends on id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, active]);

  const pick = (model: string) => {
    onChange(model);
    setText(model);
    setOpen(false);
    setActive(-1);
  };
  const close = () => {
    setOpen(false);
    setActive(-1);
    setText(value); // a typed id that isn't in the list is not kept
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.min(options.length - 1, a + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      setActive((a) => Math.max(0, a - 1));
    } else if (open && (e.key === "Home" || e.key === "End") && options.length > 0) {
      e.preventDefault();
      setActive(e.key === "Home" ? 0 : options.length - 1);
    } else if (e.key === "Enter" && open) {
      // Picks the highlighted (or only) match instead of submitting the form.
      const choice = options[active] ?? (options.length === 1 ? options[0] : undefined);
      if (choice) {
        e.preventDefault();
        pick(choice.value);
      }
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      close();
    }
  };

  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) close();
  };

  const countText =
    matches.length === models.length
      ? `${plural(models.length, "model")}${vendor ? ` from ${vendor}` : ""}`
      : `${matches.length.toLocaleString("en-US")} of ${plural(models.length, "model")} match${vendor ? ` in ${vendor}` : ""}`;

  return (
    <div className={styles.modelPicker} onBlur={onBlur}>
      <div className={styles.modelSearchRow}>
        {vendors.length > 0 && (
          <select
            className={`input ${styles.vendorSelect}`}
            aria-label="Filter models by maker"
            value={vendor}
            onChange={(e) => {
              setVendor(e.target.value);
              setActive(-1);
              setOpen(true);
            }}
          >
            <option value="">All makers</option>
            {vendors.map((v) => (
              <option key={v.vendor} value={v.vendor}>
                {v.vendor}/ ({v.count})
              </option>
            ))}
          </select>
        )}
        <input
          ref={inputRef}
          id={id}
          className="input"
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && active >= 0 && active < options.length ? optionId(active) : undefined}
          aria-describedby={`${describedBy} ${id}-count`}
          autoComplete="off"
          spellCheck={false}
          placeholder={defaultLabel ?? "Search models"}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            setActive(e.target.value ? 0 : -1);
          }}
          onClick={() => setOpen(true)}
          onKeyDown={onKeyDown}
        />
      </div>
      {open && (
        <ul id={listId} role="listbox" aria-label="Models" className={styles.modelList}>
          {options.length === 0 ? (
            <li role="presentation" className={styles.modelEmpty}>
              No model matches &ldquo;{query}&rdquo;{vendor ? ` from ${vendor}` : ""}.
            </li>
          ) : (
            options.map((o, i) => {
              const details = o.value ? info[o.value] : undefined;
              const meta = [modelInfoText(details), details?.reasoning ? "takes effort" : ""].filter(Boolean).join(" · ");
              return (
                <li
                  key={o.value || "(default)"}
                  id={optionId(i)}
                  role="option"
                  aria-selected={o.value === value}
                  className={`${styles.modelOption} ${i === active ? styles.modelOptionActive : ""}`}
                  // Keeps focus in the field, so the list doesn't close before the click lands.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => pick(o.value)}
                >
                  <span className={o.value ? `num ${styles.modelId}` : styles.modelId}>{o.label}</span>
                  {meta && <span className={styles.modelMeta}>{meta}</span>}
                </li>
              );
            })
          )}
        </ul>
      )}
      <small id={`${id}-count`} className={styles.modelCount} aria-live="polite">
        {countText}
        {matches.length > VISIBLE_MODELS && open ? `. Showing the first ${VISIBLE_MODELS}: keep typing to narrow.` : ""}
      </small>
    </div>
  );
}

/**
 * The provider's effort levels plus "Default", as a segmented control; a short note instead when the
 * provider has no effort setting.
 */
function EffortControl({ preset, value, onChange, modelInfo }: { preset: ProviderOption; value: string; onChange: (effort: string) => void; modelInfo: ModelInfo | undefined }) {
  const labelId = useId();
  const options = effortOptions(preset);
  if (options.length === 0) {
    return (
      <div className={styles.stackField}>
        <span>Effort</span>
        <small>{preset.label} doesn&apos;t offer an effort setting: the model decides how much to reason.</small>
      </div>
    );
  }
  return (
    <div className={styles.stackField}>
      <span id={labelId}>Effort</span>
      <div className={`seg ${styles.effortSeg}`} role="group" aria-labelledby={labelId}>
        {options.map((o) => (
          <button key={o.value || "default"} type="button" aria-pressed={value === o.value} className={value === o.value ? "on" : undefined} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
      <small>
        Higher effort means slower, more thorough answers, and more tokens billed by your provider. {defaultEffortHint(preset)}
        {preset.effortHelp ? ` ${preset.effortHelp}` : ""}
      </small>
      {value && modelInfo?.reasoning === false && (
        <small className={styles.formWarn}>
          {preset.label} doesn&apos;t list reasoning for this model, so {effortLabel(value).toLowerCase()} effort will likely be ignored.
        </small>
      )}
    </div>
  );
}
