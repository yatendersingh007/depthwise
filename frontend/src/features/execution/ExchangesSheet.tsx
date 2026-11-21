"use client";

import { useState, type FormEvent } from "react";
import type { ApiKeySummary, Environment } from "./api";
import { ModeTag } from "./ModeBadge";
import { connect, disconnect, errorText, refreshStatus, switchMode, useExec } from "./store";

const ENV_NAME: Record<Environment, string> = { testnet: "Binance Spot Testnet", live: "Binance Spot (mainnet)" };
const dateText = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });

/** "Connected exchanges": API keys (write-only), and the testnet / live switch. */
export default function ExchangesSheet() {
  const s = useExec();

  if (s.phase === "loading") {
    return (
      <div className="exec-sheet" aria-busy="true">
        <span className="skeleton" />
        <span className="skeleton tall" />
      </div>
    );
  }
  if (s.phase === "signed-out") {
    return <div className="empty-state">Sign in to connect an exchange. Keys are stored per account, encrypted on the server.</div>;
  }
  if (s.phase === "error" || !s.status) {
    return (
      <div className="empty-state" role="alert">
        Couldn&apos;t load your exchanges: {s.error}
        <div>
          <button type="button" className="btn small" onClick={() => void refreshStatus()}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  const { status } = s;
  return (
    <div className="exec-sheet">
      {!status.encryptionReady && (
        <div className="exec-banner warn" role="status">
          Exchange keys are disabled on this server: the administrator must set KEY_ENCRYPTION_SECRET (32+ characters) and restart the API.
        </div>
      )}
      <ModeSection keys={status.keys} mode={status.mode} liveAllowed={status.liveAllowed} phrase={status.confirmPhrase} />
      <section className="exec-section" aria-labelledby="exec-keys-h">
        <h3 id="exec-keys-h">Connected</h3>
        {status.keys.length === 0 ? (
          <div className="empty-state">No exchange connected yet. Add a Binance testnet key below to practise with test funds.</div>
        ) : (
          status.keys.map((k) => <KeyCard key={k.id} k={k} />)
        )}
      </section>
      {status.encryptionReady && <ConnectForm liveAllowed={status.liveAllowed} />}
    </div>
  );
}

function KeyCard({ k }: { k: ApiKeySummary }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const remove = async () => {
    if (!window.confirm(`Disconnect ${k.label}? The key is deleted from the server; open orders stay on the exchange.`)) return;
    setBusy(true);
    try {
      await disconnect(k.id);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <div className="exec-card">
      <div className="exec-card-main">
        <b>
          {k.label} <ModeTag mode={k.environment} />
        </b>
        <small className="num">
          Key {k.maskedKey} · added {dateText(k.createdAt)}
          {k.lastUsedAt ? ` · used ${dateText(k.lastUsedAt)}` : ""}
        </small>
        {error && (
          <small className="down" role="alert">
            {error}
          </small>
        )}
      </div>
      <button type="button" className="btn small" onClick={() => void remove()} disabled={busy} aria-label={`Disconnect ${k.label}`}>
        {busy ? "Removing…" : "Disconnect"}
      </button>
    </div>
  );
}

function ModeSection({ keys, mode, liveAllowed, phrase }: { keys: ApiKeySummary[]; mode: Environment; liveAllowed: boolean; phrase: string }) {
  const [arming, setArming] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasLiveKey = keys.some((k) => k.environment === "live");

  const choose = async (next: Environment, confirm?: string) => {
    setBusy(true);
    setError(null);
    try {
      await switchMode(next, confirm);
      setArming(false);
      setTyped("");
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const liveBlocked = !liveAllowed ? "Disabled on this server (ALLOW_LIVE_TRADING)." : !hasLiveKey ? "Connect a mainnet key first." : null;

  return (
    <section className="exec-section" aria-labelledby="exec-mode-h">
      <h3 id="exec-mode-h">Order routing</h3>
      <div className="seg" role="group" aria-label="Trading environment">
        <button type="button" className={mode === "testnet" ? "on" : ""} aria-pressed={mode === "testnet"} disabled={busy} onClick={() => mode !== "testnet" && void choose("testnet")}>
          Testnet
        </button>
        <button
          type="button"
          className={mode === "live" ? "on" : ""}
          aria-pressed={mode === "live"}
          disabled={busy || (mode !== "live" && !!liveBlocked)}
          onClick={() => mode !== "live" && setArming(true)}
          title={liveBlocked ?? "Route orders to Binance mainnet"}
        >
          Live
        </button>
      </div>
      <p>
        {mode === "live" ? (
          <>Orders go to <b>Binance mainnet with real funds</b>. Every order asks for confirmation.</>
        ) : (
          <>Orders go to the Binance Spot Testnet (test funds only). {liveBlocked && mode === "testnet" ? `Live: ${liveBlocked}` : ""}</>
        )}
      </p>
      {arming && mode !== "live" && (
        <form
          className="exec-form"
          onSubmit={(e) => {
            e.preventDefault();
            void choose("live", typed.trim());
          }}
        >
          <div className="exec-banner live" role="alert">
            Live trading places real orders with real money. Losses are yours; this app gives no advice and has no undo.
          </div>
          <label>
            Type {phrase} to enable live trading
            <input className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} autoFocus aria-describedby="exec-mode-h" />
          </label>
          <div className="exec-actions">
            <button type="button" className="btn" onClick={() => setArming(false)}>
              Cancel
            </button>
            <button type="submit" className="btn danger" disabled={busy || typed.trim() !== phrase}>
              Enable live trading
            </button>
          </div>
        </form>
      )}
      {error && (
        <div className="exec-banner error" role="alert">
          {error}
        </div>
      )}
    </section>
  );
}

function ConnectForm({ liveAllowed }: { liveAllowed: boolean }) {
  const [environment, setEnvironment] = useState<Environment>("testnet");
  const [label, setLabel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiSecret, setApiSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await connect({ environment, label: label.trim() || undefined, apiKey: apiKey.trim(), apiSecret: apiSecret.trim() });
      setApiKey("");
      setApiSecret("");
      setLabel("");
      setDone(`${ENV_NAME[environment]} connected.`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="exec-section" aria-labelledby="exec-connect-h">
      <h3 id="exec-connect-h">Connect Binance</h3>
      <p>
        {environment === "testnet" ? (
          <>
            Create a key at{" "}
            <a className="link-btn" href="https://testnet.binance.vision/" target="_blank" rel="noreferrer noopener">
              testnet.binance.vision
            </a>{" "}
            (HMAC). Test funds only.
          </>
        ) : (
          <>Use a key with Spot trading enabled and withdrawals disabled, restricted to this server&apos;s IP.</>
        )}{" "}
        The key is verified, encrypted on the server and never shown again.
      </p>
      <form className="exec-form" onSubmit={(e) => void submit(e)} autoComplete="off">
        <div className="seg" role="group" aria-label="Environment">
          <button type="button" className={environment === "testnet" ? "on" : ""} aria-pressed={environment === "testnet"} onClick={() => setEnvironment("testnet")}>
            Testnet
          </button>
          <button
            type="button"
            className={environment === "live" ? "on" : ""}
            aria-pressed={environment === "live"}
            disabled={!liveAllowed}
            title={liveAllowed ? "Binance mainnet" : "Mainnet keys are disabled on this server"}
            onClick={() => setEnvironment("live")}
          >
            Mainnet
          </button>
        </div>
        <label>
          Label (optional)
          <input className="input" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} placeholder={environment === "live" ? "Binance" : "Binance Testnet"} />
        </label>
        <label>
          API key
          <input className="input" value={apiKey} onChange={(e) => setApiKey(e.target.value)} required spellCheck={false} autoComplete="off" />
        </label>
        <label>
          Secret key
          <input className="input" type="password" value={apiSecret} onChange={(e) => setApiSecret(e.target.value)} required spellCheck={false} autoComplete="new-password" />
        </label>
        <div className="exec-actions">
          <button type="submit" className="btn primary" disabled={busy || !apiKey.trim() || !apiSecret.trim()}>
            {busy ? "Verifying…" : "Connect"}
          </button>
        </div>
        <div aria-live="polite">
          {error && (
            <div className="exec-banner error" role="alert">
              {error}
            </div>
          )}
          {done && <div className="exec-banner testnet">{done}</div>}
        </div>
      </form>
    </section>
  );
}
