"use client";

import { useEffect, useId, useState, type FormEvent, type ReactNode } from "react";
import { createTelegramLinkCode, testChannel } from "./api";
import { testOutcome } from "./describe";
import { AlertIcon } from "./icons";
import { currentSubscription, disablePush, enablePush, pushSupport } from "./push";
import { bumpPushDevices, errorMessage, loadChannels, patchChannels, useAlertChannels } from "./store";
import { LINK_AGAIN_NOTICE, linkCommand, linkInstruction, linkStatus, minutesLeft } from "./telegram";
import type { Channel, ChannelsInfo, Delivery, TelegramLinkCode, WebhookFormat } from "./types";
import type { ChannelsPatch } from "./api";
import s from "./alerts.module.css";

type Outcome = { ok: boolean; text: string } | null;

/** Runs an async action and reports its outcome as text for an aria-live status line. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);
  const run = async (fn: () => Promise<string>) => {
    setBusy(true);
    setOutcome(null);
    try {
      setOutcome({ ok: true, text: await fn() });
    } catch (err) {
      setOutcome({ ok: false, text: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };
  return { busy, outcome, run };
}

/** The status line after a test: resolves with the success text, throws with the failure text. */
const testResultText = (d: Delivery) => {
  const r = testOutcome(d);
  if (!r.ok) throw new Error(r.text);
  return r.text;
};

function Status({ outcome }: { outcome: Outcome }) {
  return (
    <p className={`${s.status} ${outcome ? (outcome.ok ? s.statusOk : s.statusErr) : ""}`} aria-live="polite">
      {outcome?.text}
    </p>
  );
}

function ChannelCard({ title, badge, children }: { title: string; badge?: ReactNode; children: ReactNode }) {
  return (
    <section className={s.card} aria-label={title}>
      <div className={s.channelHead}>
        <span>{title}</span>
        {badge}
      </div>
      <div className={s.channelBody}>{children}</div>
    </section>
  );
}

function TestButton({ channel, disabled, onResult }: { channel: Channel; disabled?: boolean; onResult: ReturnType<typeof useAction> }) {
  return (
    <button type="button" className="btn small" disabled={disabled || onResult.busy} onClick={() => void onResult.run(async () => testResultText(await testChannel(channel)))}>
      <AlertIcon name="send" size={14} /> Test
    </button>
  );
}

/** A one-field form that saves a channel setting. */
function SettingForm({
  label,
  type = "text",
  initial,
  placeholder,
  toPatch,
  savedText = () => "Saved.",
}: {
  label: string;
  type?: string;
  initial: string;
  placeholder?: string;
  toPatch: (value: string) => ChannelsPatch;
  /** Status text after a successful save; throw to report a problem. */
  savedText?: (info: ChannelsInfo) => string;
}) {
  const id = useId();
  const [value, setValue] = useState(initial);
  const save = useAction();
  useEffect(() => setValue(initial), [initial]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void save.run(async () => {
      return savedText(await patchChannels(toPatch(value.trim())));
    });
  };
  return (
    <form onSubmit={submit} className={s.stack}>
      <label className={s.label} htmlFor={id}>
        {label}
      </label>
      <div className={s.inline}>
        <input id={id} className="input" type={type} value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" onChange={(e) => setValue(e.target.value)} />
        <button type="submit" className="btn small" disabled={save.busy || value.trim() === initial}>
          Save
        </button>
      </div>
      <Status outcome={save.outcome} />
    </form>
  );
}

function PushCard({ info }: { info: ChannelsInfo }) {
  const support = pushSupport();
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const action = useAction();
  const test = useAction();

  useEffect(() => {
    let live = true;
    currentSubscription()
      .then((sub) => live && setSubscribed(sub !== null))
      .catch(() => live && setSubscribed(false));
    return () => {
      live = false;
    };
  }, []);

  const toggle = () =>
    action.run(async () => {
      if (subscribed) {
        await disablePush();
        setSubscribed(false);
        bumpPushDevices(-1);
        return "Push is off for this browser.";
      }
      await enablePush(info.vapidPublicKey);
      setSubscribed(true);
      bumpPushDevices(1);
      return "Push is on for this browser.";
    });

  const badge =
    subscribed == null ? (
      <span className="skeleton skeleton-text" style={{ width: 54 }} />
    ) : (
      <span className={`badge ${subscribed ? "badge-accent" : ""}`}>{subscribed ? "On here" : "Off here"}</span>
    );

  return (
    <ChannelCard title="Browser push" badge={support === "supported" ? badge : undefined}>
      {support === "supported" ? (
        <>
          <p>
            Notifications from the server, even when Depthbeam is closed. {info.pushDevices > 0 ? `${info.pushDevices} browser${info.pushDevices === 1 ? "" : "s"} subscribed.` : "No browsers subscribed yet."}
          </p>
          <div className={s.inline}>
            <button type="button" className={`btn small ${subscribed ? "" : "primary"}`} disabled={subscribed == null || action.busy} onClick={() => void toggle()}>
              {subscribed ? "Turn off for this browser" : "Turn on for this browser"}
            </button>
            <TestButton channel="push" disabled={info.pushDevices === 0} onResult={test} />
          </div>
          <Status outcome={action.outcome ?? test.outcome} />
        </>
      ) : (
        <p>{support === "insecure" ? "Push needs HTTPS (or localhost)." : "This browser does not support push notifications."}</p>
      )}
    </ChannelCard>
  );
}

/** How often the card checks whether the bot has received the code, while one is showing. */
const LINK_POLL_MS = 3000;

function TelegramCard({ info }: { info: ChannelsInfo }) {
  const test = useAction();
  const link = useAction();
  const unlink = useAction();
  const copy = useAction();
  const [issued, setIssued] = useState<TelegramLinkCode | null>(null);
  const linked = Boolean(info.config.telegramChatId);

  // Once the chat is linked the code is spent; until then keep asking the server whether the bot saw it.
  useEffect(() => {
    if (linked) {
      setIssued(null);
      return;
    }
    if (!issued) return;
    const timer = setInterval(() => {
      if (issued.expiresAt <= Date.now()) {
        setIssued(null);
        return;
      }
      void loadChannels();
    }, LINK_POLL_MS);
    return () => clearInterval(timer);
  }, [issued, linked]);

  if (!info.available.telegram) {
    return (
      <ChannelCard title="Telegram" badge={<span className="badge">Unavailable</span>}>
        <p>Telegram is not set up on this server (it needs a TELEGRAM_BOT_TOKEN).</p>
      </ChannelCard>
    );
  }
  const requestCode = () =>
    link.run(async () => {
      const made = await createTelegramLinkCode();
      setIssued(made);
      return `Code ready. It works for ${minutesLeft(made.expiresAt, Date.now())} minutes.`;
    });
  return (
    <ChannelCard title="Telegram" badge={linked ? <span className="badge badge-accent">Linked</span> : undefined}>
      <p>{linkStatus(linked)}</p>
      {info.config.telegramCleared && !linked ? <p role="note">{LINK_AGAIN_NOTICE}</p> : null}
      <p>Link the chat that should get alerts: ask for a code, then send it to the bot in a private chat.</p>
      <div className={s.inline}>
        <button type="button" className={`btn small ${linked ? "" : "primary"}`} disabled={link.busy} onClick={() => void requestCode()}>
          Link Telegram
        </button>
        {linked ? (
          <button
            type="button"
            className="btn small"
            disabled={unlink.busy}
            onClick={() =>
              void unlink.run(async () => {
                await patchChannels({ telegramChatId: null });
                return "Telegram unlinked.";
              })
            }
          >
            Unlink
          </button>
        ) : null}
      </div>
      <Status outcome={link.outcome ?? unlink.outcome} />
      {issued && !linked ? (
        <>
          <div className={s.inline}>
            <code className={s.secret}>{linkInstruction(issued.code, issued.bot ?? info.telegramBot)}</code>
            <button
              type="button"
              className="icon-btn small"
              aria-label="Copy command"
              title="Copy"
              onClick={() =>
                void copy.run(async () => {
                  await navigator.clipboard.writeText(linkCommand(issued.code));
                  return "Command copied.";
                })
              }
            >
              <AlertIcon name="copy" />
            </button>
          </div>
          <Status outcome={copy.outcome} />
        </>
      ) : null}
      <div className={s.inline}>
        <TestButton channel="telegram" disabled={!linked} onResult={test} />
      </div>
      <Status outcome={test.outcome} />
    </ChannelCard>
  );
}

function WebhookCard({ info }: { info: ChannelsInfo }) {
  const test = useAction();
  const secretAction = useAction();
  const formatAction = useAction();
  const formatLabelId = useId();
  const [reveal, setReveal] = useState(false);
  if (!info.available.webhook) {
    return (
      <ChannelCard title="Webhook" badge={<span className="badge badge-accent">Pro</span>}>
        <p>POST each firing as signed JSON to your own endpoint (bots, Discord, Zapier…). Available on the Pro plan.</p>
      </ChannelCard>
    );
  }
  const secret = info.config.webhookSecret;
  const format = info.config.webhookFormat ?? "envelope";
  const setFormat = (next: WebhookFormat) =>
    void formatAction.run(async () => {
      await patchChannels({ webhookFormat: next });
      return next === "message" ? "Each firing now sends the alert's message as the body." : "Each firing now sends the signed JSON envelope.";
    });
  return (
    <ChannelCard title="Webhook" badge={info.config.webhookUrl ? <span className="badge badge-accent">Set</span> : undefined}>
      <p>
        Each firing is POSTed to your endpoint, signed in <code>X-Depthbeam-Signature</code> (HMAC-SHA256 of <code>timestamp.body</code>, timestamp in{" "}
        <code>X-Depthbeam-Timestamp</code>). Failed deliveries are retried. Private and local addresses are refused. Don&apos;t put secrets in alert
        messages.
      </p>
      <SettingForm label="Endpoint URL" type="url" initial={info.config.webhookUrl ?? ""} placeholder="https://example.com/hook" toPatch={(v) => ({ webhookUrl: v || null })} />
      <span className={s.label} id={formatLabelId}>
        Body
      </span>
      <div className="seg" role="group" aria-labelledby={formatLabelId}>
        {(["envelope", "message"] as const).map((f) => (
          <button key={f} type="button" className={format === f ? "on" : ""} aria-pressed={format === f} disabled={formatAction.busy} onClick={() => format !== f && setFormat(f)}>
            {f === "envelope" ? "JSON envelope" : "Alert message only"}
          </button>
        ))}
      </div>
      <p>
        {format === "envelope"
          ? "JSON with the event, alert, price, message and rule readings (application/json)."
          : "The alert's message as written: sent as application/json when it is valid JSON, otherwise as text/plain. Alerts without a message send the rule readings."}
      </p>
      <Status outcome={formatAction.outcome} />
      <span className={s.label}>Signing secret</span>
      <div className={s.inline}>
        <code className={s.secret} aria-label={reveal ? "Signing secret" : "Signing secret (hidden)"}>
          {reveal ? secret : "•".repeat(24)}
        </code>
        <button type="button" className="icon-btn small" aria-label={reveal ? "Hide secret" : "Show secret"} aria-pressed={reveal} title={reveal ? "Hide" : "Show"} onClick={() => setReveal(!reveal)}>
          <AlertIcon name="eye" />
        </button>
        <button
          type="button"
          className="icon-btn small"
          aria-label="Copy secret"
          title="Copy"
          onClick={() =>
            void secretAction.run(async () => {
              await navigator.clipboard.writeText(secret);
              return "Secret copied.";
            })
          }
        >
          <AlertIcon name="copy" />
        </button>
        <button
          type="button"
          className="icon-btn small"
          aria-label="Generate a new secret"
          title="New secret"
          disabled={secretAction.busy}
          onClick={() =>
            void secretAction.run(async () => {
              await patchChannels({ rotateWebhookSecret: true });
              return "New secret generated. Update your receiver.";
            })
          }
        >
          <AlertIcon name="refresh" />
        </button>
      </div>
      <Status outcome={secretAction.outcome} />
      <div className={s.inline}>
        <TestButton channel="webhook" disabled={!info.config.webhookUrl} onResult={test} />
      </div>
      <Status outcome={test.outcome} />
    </ChannelCard>
  );
}

const emailSavedText = (info: ChannelsInfo) => {
  const sent = info.emailConfirmation;
  if (!sent) return "Saved.";
  if (!sent.ok) throw new Error(sent.error ?? "Couldn't send the confirmation email");
  return `Confirmation link sent to ${info.config.emailPending}.`;
};

function EmailCard({ info }: { info: ChannelsInfo }) {
  const test = useAction();
  if (!info.available.email) {
    return (
      <ChannelCard title="Email" badge={<span className="badge">Unavailable</span>}>
        <p>Email is not set up on this server (it needs an SMTP_URL).</p>
      </ChannelCard>
    );
  }
  return (
    <ChannelCard title="Email">
      <SettingForm
        label="Send to"
        type="email"
        initial={info.config.email ?? ""}
        placeholder={info.accountEmail}
        toPatch={(v) => ({ email: v || null })}
        savedText={emailSavedText}
      />
      {info.config.emailPending ? (
        <p role="note">
          Waiting for confirmation of {info.config.emailPending}. Open the link we emailed there; alerts go to{" "}
          {info.config.email ?? (info.accountEmailVerified ? info.accountEmail : "no address")} until then.
        </p>
      ) : info.accountEmailVerified || info.config.email ? (
        <p>Leave empty to use your account email.</p>
      ) : (
        <p>Your account email isn&apos;t confirmed yet. Enter it (or another address) above and open the link we send to start receiving alerts.</p>
      )}
      <div className={s.inline}>
        <TestButton channel="email" onResult={test} />
      </div>
      <Status outcome={test.outcome} />
    </ChannelCard>
  );
}

export default function ChannelsView() {
  const { phase, info, error } = useAlertChannels();
  useEffect(() => {
    void loadChannels();
  }, []);

  if (!info) {
    if (phase === "error") {
      return (
        <div className={s.view}>
          <div className="empty-state" role="alert">
            Couldn&apos;t load your channels. {error}{" "}
            <button type="button" className="link-btn" onClick={() => void loadChannels()}>
              Try again
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className={s.view} aria-busy="true" aria-label="Loading channels">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className={`skeleton ${s.skeletonCard}`} />
        ))}
      </div>
    );
  }
  return (
    <div className={s.view}>
      <PushCard info={info} />
      <TelegramCard info={info} />
      <WebhookCard info={info} />
      <EmailCard info={info} />
    </div>
  );
}
