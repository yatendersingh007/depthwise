"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ANTHROPIC_CONSOLE_URL, ANTHROPIC_KEY_RE, deleteByok, fetchByok, saveByok, setByokAlwaysUse, type ByokState } from "@/features/ai-analyst/api";
import { useAuth } from "@/hooks/useAuth";
import { ApiError } from "@/lib/api";
import { toFormError } from "../api";
import { SettingsCard, SignInPrompt, SwitchRow } from "./parts";
import styles from "../account.module.css";

type Load = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; state: ByokState };
type Status = { kind: "idle" | "busy" } | { kind: "done"; message: string } | { kind: "error"; message: string };

/** The server's own words for key errors (rejected, couldn't check, too many changes); generic text otherwise. */
const keyError = (err: unknown) => (err instanceof ApiError && typeof (err.body as { error?: unknown } | undefined)?.error === "string" ? err.message : toFormError(err).message);

const day = (ms: number | null) => (ms ? new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : null);

/** Settings → AI: the user's own Anthropic API key, used on top of the plan's monthly AI credits. */
export default function AiKeyTab() {
  const auth = useAuth();
  if (auth.status === "loading") return <div className={`skeleton ${styles.cardSkeleton}`} aria-busy="true" />;
  if (!auth.user) return <SignInPrompt what="add your own AI key" />;
  return (
    <div className={styles.setStack}>
      <AiKeyCard />
    </div>
  );
}

function AiKeyCard() {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "idle" });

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

  const description = "Your plan includes monthly AI credits. Add your own Anthropic API key to keep asking once they run out.";

  if (load.kind === "loading") return <div className={`skeleton ${styles.cardSkeleton}`} aria-busy="true" />;
  if (load.kind === "error") {
    return (
      <SettingsCard title="AI key" description={description} icon="key">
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
  const busy = status.kind === "busy";

  const toggle = async (on: boolean) => {
    setStatus({ kind: "busy" });
    try {
      setLoad({ kind: "ready", state: await setByokAlwaysUse(on) });
      setStatus({ kind: "idle" });
    } catch (err) {
      setStatus({ kind: "error", message: keyError(err) });
    }
  };

  const remove = async () => {
    setStatus({ kind: "busy" });
    try {
      await deleteByok();
      setConfirmRemove(false);
      setEditing(false);
      await refresh();
      setStatus({ kind: "done", message: "Key removed. Questions use your plan's credits only." });
    } catch (err) {
      setStatus({ kind: "error", message: keyError(err) });
    }
  };

  return (
    <SettingsCard title="AI key" description={description} icon="key">
      <p className={styles.muted}>
        Questions answered with your key are billed by Anthropic to your own account and don&apos;t use plan credits. Create or revoke keys and see
        their usage in the{" "}
        <a href={ANTHROPIC_CONSOLE_URL} target="_blank" rel="noopener noreferrer">
          Anthropic Console
        </a>
        . Your key is stored encrypted and is never shown again after you save it.
      </p>

      {!s.available ? (
        <p className={styles.muted}>Saving your own key isn&apos;t available on this server yet.</p>
      ) : (
        <>
          {s.present && (
            <div className={styles.inlineForm}>
              <div className={styles.formFoot}>
                <span className={styles.muted}>
                  Key <span className="num">••••{s.last4}</span> · added {day(s.addedAt)} · {s.lastUsedAt ? `last used ${day(s.lastUsedAt)}` : "not used yet"}
                </span>
                {!confirmRemove ? (
                  <span className={styles.btnRow}>
                    <button className="btn small" onClick={() => setEditing((e) => !e)} disabled={busy} aria-expanded={editing}>
                      Replace
                    </button>
                    <button className="btn small" onClick={() => setConfirmRemove(true)} disabled={busy}>
                      Remove
                    </button>
                  </span>
                ) : (
                  <span className={styles.btnRow}>
                    <button className="btn small" onClick={() => setConfirmRemove(false)} disabled={busy}>
                      Keep it
                    </button>
                    <button className={`btn small ${styles.dangerBtn}`} onClick={() => void remove()} disabled={busy}>
                      {busy ? "Removing…" : "Remove key"}
                    </button>
                  </span>
                )}
              </div>
              {s.lastError && (
                <p className={styles.formError} role="status">
                  Last problem{s.lastErrorAt ? ` (${day(s.lastErrorAt)})` : ""}: {s.lastError}
                </p>
              )}
              <SwitchRow
                label="Always use my key"
                description="Use your key even while plan credits remain. Otherwise it is used only after they run out."
                checked={s.alwaysUse}
                disabled={busy}
                onChange={(on) => void toggle(on)}
              />
            </div>
          )}
          {(!s.present || editing) && (
            <KeyForm
              replacing={s.present}
              busy={busy}
              setStatus={setStatus}
              onSaved={(next) => {
                setLoad({ kind: "ready", state: next });
                setEditing(false);
              }}
            />
          )}
        </>
      )}
      <span className={status.kind === "error" ? styles.formError : styles.formOk} role="status" aria-live="polite">
        {status.kind === "done" && status.message}
        {status.kind === "error" && status.message}
      </span>
    </SettingsCard>
  );
}

function KeyForm({ replacing, busy, setStatus, onSaved }: { replacing: boolean; busy: boolean; setStatus: (s: Status) => void; onSaved: (s: ByokState) => void }) {
  const [value, setValue] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const key = value.trim();
    if (!ANTHROPIC_KEY_RE.test(key)) return setStatus({ kind: "error", message: "Paste a full Anthropic API key. It starts with sk-ant-." });
    setStatus({ kind: "busy" });
    try {
      const next = await saveByok(key);
      // The key is not kept in the page once the server has it.
      setValue("");
      onSaved(next);
      setStatus({ kind: "done", message: "Key checked with Anthropic and saved." });
    } catch (err) {
      setStatus({ kind: "error", message: keyError(err) });
    }
  };
  return (
    <form className={styles.inlineForm} onSubmit={submit}>
      <label className={styles.stackField}>
        <span>{replacing ? "New Anthropic API key" : "Anthropic API key"}</span>
        <input
          className="input"
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder="sk-ant-…"
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <small>We check it with Anthropic before saving it.</small>
      </label>
      <div className={styles.formFoot}>
        <span />
        <button type="submit" className="btn primary small" disabled={busy || !value.trim()}>
          {busy ? "Checking…" : replacing ? "Replace key" : "Save key"}
        </button>
      </div>
    </form>
  );
}
