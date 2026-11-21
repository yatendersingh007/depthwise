"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useAuth } from "@/hooks/useAuth";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { formatPct, formatTime } from "@/lib/format";
import { instanceLabels } from "@/lib/indicatorModel";
import { loadJson, saveJson } from "@/lib/storage";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { contextIndicators } from "./api";
import { dataUsedLine } from "./dataUsed";
import { Icon } from "@/components/shell/Icon";
import { AiIcon } from "./icons";
import { Markdown } from "./Markdown";
import { AlertCard, DrawingsCard, StrategyCard } from "./ProposalCards";
import { DESCRIBE_PROMPT, EXPLAIN_PROMPT } from "./RangeSelect";
import { clearRequest, selectRange, setSelecting, setSelection, useCopilotStore } from "./store";
import { useCopilot, type ChatMessage } from "./useCopilot";
import styles from "./ai.module.css";

const DISCLAIMER = "AI analysis of market data, not financial advice. It can be wrong; verify before you trade.";
/** The unsent question survives a sign-in gate, an error and a reload. */
const DRAFT_KEY = "tradeview:ai-draft";
const MAX_DRAFT = 4000;

/** The AI analyst sidebar panel: conversation, suggested prompts, chart context and composer. */
export default function AnalystPanel() {
  const ws = useWorkspace();
  const auth = useAuth();
  const { symbol, interval } = ws;
  const { selecting, selection, request } = useCopilotStore();
  const copilot = useCopilot(symbol, interval);
  const { messages, status, streaming, send, reloadStatus } = copilot;
  const [draft, setDraftState] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  // Restore the unsent draft after mount; keep it saved as it changes.
  useEffect(() => {
    const saved = loadJson<unknown>(DRAFT_KEY, "");
    if (typeof saved === "string" && saved) setDraftState(saved.slice(0, MAX_DRAFT));
  }, []);
  const setDraft = (text: string) => {
    setDraftState(text);
    saveJson(DRAFT_KEY, text);
  };

  // Signing in or out elsewhere (the account menu, another tab's session) rechecks the analyst's status.
  const userId = auth.user?.id ?? null;
  const firstAuth = useRef(true);
  useEffect(() => {
    if (firstAuth.current) {
      firstAuth.current = false;
      return;
    }
    void reloadStatus();
  }, [userId, reloadStatus]);

  const range = selection && selection.symbol === symbol && selection.interval === interval ? selection : null;
  const enabled = status.kind === "ready" && status.status.enabled;
  const signedIn = status.kind === "ready" && status.status.signedIn;
  const ready = enabled && signedIn;
  const credits = status.kind === "ready" ? status.status.credits : null;
  const outOfCredits = credits != null && credits.remaining <= 0;
  const canSend = ready && !streaming && !outOfCredits;

  /** Legend labels of the indicators drawn on the chart (sent with every question). */
  const labels = instanceLabels(ws.indicators);
  const indicators = contextIndicators(ws.indicators.filter((i) => i.visible).map((i) => labels.get(i.id) ?? i.type));

  /** The bars currently on screen, or undefined before the chart mounts. */
  const visibleBars = () => {
    const handle = ws.chart;
    const visible = handle?.chart.timeScale().getVisibleLogicalRange();
    if (!handle || !visible || handle.symbol !== symbol || handle.interval !== interval) return undefined;
    const picked = selectRange(handle.candles(), visible.from, visible.to, handle.symbol, handle.interval);
    return picked ? { from: picked.from, to: picked.to } : undefined;
  };

  // A prompt requested from the chart hint ("Explain selection") is sent once the panel can.
  useEffect(() => {
    if (!request || !canSend) return;
    clearRequest(request.id);
    void send(request.prompt, range, { indicators });
    // indicators are read at send time; re-running for a new label list would resend.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, canSend, send, range]);

  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const submit = (text = draft, withVisible = false) => {
    if (!canSend || !text.trim()) return;
    void send(text, range, { indicators, visible: withVisible && !range ? visibleBars() : undefined });
    if (text === draft) setDraft("");
    stick.current = true;
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  const prefill = (text: string) => {
    setDraft(text);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(text.length, text.length);
    });
  };

  const pickVisibleRange = () => {
    const handle = ws.chart;
    const visible = handle?.chart.timeScale().getVisibleLogicalRange();
    if (!handle || !visible) return;
    const picked = selectRange(handle.candles(), visible.from, visible.to, handle.symbol, handle.interval);
    if (picked) setSelection(picked);
  };

  const newChat = () => {
    copilot.clear();
    setSelection(null);
    inputRef.current?.focus();
  };

  const base = symbol.replace(/(USDT|USDC|FDUSD|BUSD|BTC|ETH)$/, "") || symbol;
  const tf = intervalLabel(interval);

  return (
    <div className={styles.panel}>
      <header className={styles.header}>
        <span className={styles.brand} aria-hidden>
          <Icon name="analyst" size={16} />
        </span>
        <div className={styles.titles}>
          <span className={styles.title}>AI Analyst</span>
          <span className={styles.subtitle}>Reads this chart&apos;s market data</span>
        </div>
        {credits && (
          <span
            className={`${styles.credits} ${credits.remaining <= Math.max(3, credits.limit * 0.1) ? styles.low : ""}`}
            title={`Resets ${new Date(credits.resetsAt).toLocaleDateString()}`}
          >
            <span className="num">{credits.remaining}</span> / <span className="num">{credits.limit}</span> credits
          </span>
        )}
        <button
          type="button"
          className="btn small"
          onClick={newChat}
          disabled={messages.length === 0 && !range}
          title="Start a new conversation (clears the thread and the selected range)"
        >
          <AiIcon name="trash" size={14} /> New chat
        </button>
      </header>

      <p className={styles.disclaimer}>{DISCLAIMER}</p>

      <div className={styles.context} aria-label="Chart context">
        <span className={styles.ctxChip}>
          {symbol} · {tf}
        </span>
        {range ? (
          <span className={styles.rangeChip}>
            <span>
              <span className="num">{range.bars}</span> bars · <span className="num">{formatTime(range.from)}</span> →{" "}
              <span className="num">{formatTime(range.to)}</span>{" "}
              <span className={`num ${range.changePct >= 0 ? "up" : "down"}`}>{formatPct(range.changePct)}</span>
            </span>
            <button type="button" onClick={() => setSelection(null)} aria-label="Clear selected range" title="Clear selected range">
              <AiIcon name="trash" size={13} />
            </button>
          </span>
        ) : (
          <>
            <button type="button" className={styles.ctxAction} aria-pressed={selecting} onClick={() => setSelecting(!selecting)} title="Explain selection: drag across the chart (Alt+Q)">
              <AiIcon name="range" size={14} /> {selecting ? "Selecting…" : "Select range"}
            </button>
            <button type="button" className={styles.ctxAction} onClick={pickVisibleRange} disabled={!ws.chart} title="Use the bars currently on screen">
              Visible range
            </button>
          </>
        )}
      </div>

      <Body
        status={status}
        onRetryStatus={() => void reloadStatus()}
        empty={messages.length === 0}
        welcome={
          <Welcome
            disabled={!canSend}
            hasRange={Boolean(range)}
            rangeLabel={range ? `${range.bars} bars from ${formatTime(range.from)}` : null}
            onExplain={() => (range ? submit(EXPLAIN_PROMPT) : setSelecting(true))}
            onDescribe={() => submit(range ? DESCRIBE_PROMPT : `Describe the current setup on ${symbol} ${tf}: trend, momentum, volatility and key levels.`, true)}
            onAlert={() => prefill(`Alert me when ${base} `)}
            onStrategy={() => prefill(`Build and backtest a strategy for ${symbol} ${tf} that `)}
            onFlow={() => submit(`What do funding, open interest and the order book say about ${symbol} right now?`)}
          />
        }
      >
        <div
          ref={logRef}
          className={styles.log}
          aria-label="Conversation"
          tabIndex={0}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          }}
        >
          {messages.map((m) => (
            <Message
              key={m.id}
              m={m}
              onRetry={() => copilot.retry(m.id, range, visibleBars())}
              onEdit={() => {
                const q = copilot.questionFor(m.id);
                if (q) prefill(q.content);
              }}
              onProposal={(pid, state) => copilot.setProposalState(m.id, pid, state)}
              canRetry={canSend}
            />
          ))}
        </div>
      </Body>

      <p className="sr-only" aria-live="polite">
        {streaming ? "The analyst is answering." : messages.length ? "Answer ready." : ""}
      </p>

      {enabled && (
        <>
          {!signedIn && (
            <div className={styles.notice} role="status">
              <span>Sign in to ask the analyst. Questions use monthly credits from your plan. Anything you&apos;ve typed is kept.</span>
              <span className={styles.gateActions}>
                <button type="button" className="btn small primary" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn, { mode: "signin" })}>
                  Sign in
                </button>
                <button type="button" className="btn small" onClick={() => void reloadStatus()}>
                  I&apos;ve signed in
                </button>
              </span>
            </div>
          )}
          {signedIn && outOfCredits && credits && (
            <div className={styles.notice} role="status">
              You&apos;ve used this month&apos;s AI credits. They reset on {new Date(credits.resetsAt).toLocaleDateString()}. Your question is kept until then.
            </div>
          )}
          <div className={styles.composer}>
            <textarea
              ref={inputRef}
              className={styles.input}
              rows={1}
              value={draft}
              maxLength={MAX_DRAFT}
              placeholder={range ? `Ask about the selected ${range.bars} bars on ${symbol} · ${tf}…` : `Ask about ${symbol} · ${tf}…`}
              aria-label="Message the AI analyst"
              aria-describedby={!signedIn || outOfCredits ? undefined : "ai-composer-hint"}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              disabled={!signedIn || outOfCredits}
            />
            {streaming ? (
              <button type="button" className={`${styles.send} ${styles.stop}`} onClick={copilot.stop} aria-label="Stop answering" title="Stop">
                <AiIcon name="stop" size={16} />
              </button>
            ) : (
              <button type="button" className={styles.send} onClick={() => submit()} disabled={!canSend || !draft.trim()} aria-label="Send" title="Send (Enter)">
                <AiIcon name="send" size={16} />
              </button>
            )}
          </div>
          <span id="ai-composer-hint" className={styles.hint}>
            Enter to send · Shift+Enter for a new line · each question uses 1 credit
          </span>
        </>
      )}
    </div>
  );
}

function Body({
  status,
  onRetryStatus,
  empty,
  welcome,
  children,
}: {
  status: ReturnType<typeof useCopilot>["status"];
  onRetryStatus: () => void;
  empty: boolean;
  welcome: ReactNode;
  children: ReactNode;
}) {
  if (status.kind === "loading") {
    return (
      <div className={styles.skeletonStack} aria-busy="true" aria-label="Loading the AI analyst">
        <span className="skeleton skeleton-text" style={{ width: "60%" }} />
        <span className={`skeleton ${styles.skeletonBlock}`} />
        <span className={`skeleton ${styles.skeletonBlock}`} />
        <span className={`skeleton ${styles.skeletonBlock}`} />
      </div>
    );
  }
  if (status.kind === "error") {
    return (
      <div className="empty-state" role="alert">
        Couldn&apos;t reach the AI service: {status.message}
        <div style={{ marginTop: "var(--s-3)" }}>
          <button type="button" className="btn small" onClick={onRetryStatus}>
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!status.status.enabled) {
    return (
      <div className="empty-state">
        The AI analyst isn&apos;t set up on this server yet. Add an <code>ANTHROPIC_API_KEY</code> to the backend environment and restart it to turn it on.
      </div>
    );
  }
  // Signed out: the suggestions stay visible (disabled) and the gate sits inline above the composer.
  return empty ? <div className={styles.log}>{welcome}</div> : <>{children}</>;
}

function Welcome(p: {
  disabled: boolean;
  hasRange: boolean;
  rangeLabel: string | null;
  onExplain: () => void;
  onDescribe: () => void;
  onAlert: () => void;
  onStrategy: () => void;
  onFlow: () => void;
}) {
  const items = [
    { title: "Explain selection", hint: p.rangeLabel ?? "Select a range on the chart first", run: p.onExplain, armsTool: !p.hasRange },
    { title: "Describe this setup", hint: "Uses the bars on screen and your indicators", run: p.onDescribe },
    { title: "Create an alert", hint: "“Alert me when BTC breaks the weekly high”", run: p.onAlert },
    { title: "Build a strategy", hint: "Turn an idea into rules and backtest it", run: p.onStrategy },
    { title: "Funding & order book", hint: "Perp funding, open interest and book depth", run: p.onFlow },
  ];
  return (
    <div className={styles.welcome}>
      <p className={styles.welcomeText}>
        Ask about the chart in plain language. Answers use live Binance data and the chart&apos;s own indicator math; alerts and strategies come back as cards for you to confirm.
      </p>
      <div className={styles.suggestions}>
        {items.map((s) => (
          <button type="button" key={s.title} className={styles.suggestion} onClick={s.run} disabled={p.disabled && !s.armsTool}>
            <Icon name="analyst" size={16} />
            <span>
              <b>{s.title}</b>
              <small>{s.hint}</small>
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

function Message({
  m,
  onRetry,
  onEdit,
  onProposal,
  canRetry,
}: {
  m: ChatMessage;
  onRetry: () => void;
  onEdit: () => void;
  onProposal: (id: string, state: "accepted" | "dismissed") => void;
  canRetry: boolean;
}) {
  if (m.role === "user") {
    return (
      <div className={`${styles.msg} ${styles.user}`}>
        {m.range && (
          <span className={styles.userRange}>
            {m.range.bars} bars · {formatTime(m.range.from)} → {formatTime(m.range.to)}
          </span>
        )}
        {m.content}
      </div>
    );
  }
  return (
    <article className={`${styles.msg} ${styles.assistant}`} aria-busy={m.streaming || undefined}>
      <span className={styles.meta}>
        <Icon name="analyst" size={13} /> Analyst
      </span>
      {m.tools && m.tools.length > 0 && (
        <div className={styles.tools}>
          {m.tools.map((t) => (
            <span key={t.id} className={`${styles.tool} ${t.status === "running" ? styles.toolRunning : t.status === "error" ? styles.toolError : ""}`}>
              <span className={styles.dot} aria-hidden />
              <span>{t.summary ?? `${t.name.replace(/_/g, " ")}…`}</span>
            </span>
          ))}
        </div>
      )}
      {m.content ? (
        <Markdown text={m.content} />
      ) : (
        m.streaming && (
          <span className={styles.typing} aria-label="Thinking">
            <span />
            <span />
            <span />
          </span>
        )
      )}
      {m.notices?.map((n, i) => (
        <div key={i} className={styles.notice}>
          {n}
        </div>
      ))}
      {m.proposals?.map((p) =>
        p.proposal.kind === "alert" ? (
          <AlertCard key={p.id} data={p.proposal.data} state={p.state} onState={(s) => s !== "pending" && onProposal(p.id, s)} />
        ) : p.proposal.kind === "drawings" ? (
          <DrawingsCard key={p.id} data={p.proposal.data} state={p.state} onState={(s) => s !== "pending" && onProposal(p.id, s)} />
        ) : (
          <StrategyCard key={p.id} spec={p.proposal.data} state={p.state} onState={(s) => s !== "pending" && onProposal(p.id, s)} />
        ),
      )}
      {m.error && (
        <div className={styles.error} role="alert">
          <span>{m.error}</span>
          {canRetry ? (
            <button type="button" className="btn small" onClick={onRetry} title="Ask the same question again">
              Retry
            </button>
          ) : (
            <button type="button" className="btn small" onClick={onEdit} title="Put this question back in the message box">
              Edit question
            </button>
          )}
        </div>
      )}
      {m.used && !m.streaming && (m.content || m.tools?.length) ? (
        <p className={styles.used}>
          <span className={styles.usedLabel}>Data used</span> {dataUsedLine(m.used, m.tools)}
        </p>
      ) : null}
    </article>
  );
}
