"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { formatPct, formatTime } from "@/lib/format";
import { intervalLabel } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { AiIcon } from "./icons";
import { Markdown } from "./Markdown";
import { AlertCard, StrategyCard } from "./ProposalCards";
import { DESCRIBE_PROMPT, EXPLAIN_PROMPT } from "./RangeSelect";
import { clearRequest, selectRange, setSelecting, setSelection, useCopilotStore } from "./store";
import { useCopilot, type ChatMessage } from "./useCopilot";
import styles from "./ai.module.css";

const DISCLAIMER = "AI analysis of market data, not financial advice. It can be wrong; verify before you trade.";

/** The AI Copilot sidebar panel: conversation, suggested prompts, chart context and composer. */
export default function CopilotPanel() {
  const ws = useWorkspace();
  const { symbol, interval } = ws;
  const { selecting, selection, request } = useCopilotStore();
  const copilot = useCopilot(symbol, interval);
  const { messages, status, streaming, send } = copilot;
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const range = selection && selection.symbol === symbol && selection.interval === interval ? selection : null;
  const ready = status.kind === "ready" && status.status.enabled && status.status.signedIn;
  const credits = status.kind === "ready" ? status.status.credits : null;
  const outOfCredits = credits != null && credits.remaining <= 0;
  const canSend = ready && !streaming && !outOfCredits;

  // A prompt requested from the chart hint ("Explain move") is sent once the panel can.
  useEffect(() => {
    if (!request || !canSend) return;
    clearRequest(request.id);
    void send(request.prompt, range);
  }, [request, canSend, send, range]);

  useLayoutEffect(() => {
    const el = logRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const submit = (text = draft) => {
    if (!canSend || !text.trim()) return;
    void send(text, range);
    setDraft("");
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

  const base = symbol.replace(/(USDT|USDC|FDUSD|BUSD|BTC|ETH)$/, "") || symbol;
  const tf = intervalLabel(interval);

  return (
    <div className={styles.panel}>
      <header className={styles.header}>
        <span className={styles.brand} aria-hidden>
          <AiIcon name="spark" size={16} />
        </span>
        <div className={styles.titles}>
          <span className={styles.title}>AI Copilot</span>
          <span className={styles.subtitle}>{status.kind === "ready" ? status.status.model : "Claude"}</span>
        </div>
        {credits && (
          <span
            className={`${styles.credits} ${credits.remaining <= Math.max(3, credits.limit * 0.1) ? styles.low : ""}`}
            title={`Resets ${new Date(credits.resetsAt).toLocaleDateString()}`}
          >
            <span className="num">{credits.remaining}</span> / <span className="num">{credits.limit}</span> credits
          </span>
        )}
        {messages.length > 0 && (
          <button className="icon-btn ghost small" onClick={copilot.clear} aria-label="Clear conversation" title="Clear conversation">
            <AiIcon name="trash" size={16} />
          </button>
        )}
      </header>

      <p className={styles.disclaimer}>{DISCLAIMER}</p>

      <div className={styles.context} aria-label="Chart context">
        <span className={styles.ctxChip}>
          {symbol} · {tf}
        </span>
        {range ? (
          <span className={styles.rangeChip}>
            <span>
              <span className="num">{range.bars}</span> bars{" "}
              <span className={`num ${range.changePct >= 0 ? "up" : "down"}`}>{formatPct(range.changePct)}</span>
            </span>
            <button onClick={() => setSelection(null)} aria-label="Clear selected range" title="Clear selected range">
              <AiIcon name="trash" size={13} />
            </button>
          </span>
        ) : (
          <>
            <button className={styles.ctxAction} aria-pressed={selecting} onClick={() => setSelecting(!selecting)} title="Drag across the chart (Alt+E)">
              <AiIcon name="range" size={14} /> {selecting ? "Selecting…" : "Select range"}
            </button>
            <button className={styles.ctxAction} onClick={pickVisibleRange} disabled={!ws.chart} title="Use the bars currently on screen">
              Visible range
            </button>
          </>
        )}
      </div>

      <Body
        status={status}
        onRetryStatus={() => void copilot.reloadStatus()}
        empty={messages.length === 0}
        welcome={
          <Welcome
            disabled={!canSend}
            hasRange={Boolean(range)}
            rangeLabel={range ? `${range.bars} bars from ${formatTime(range.from)}` : null}
            onExplain={() => (range ? submit(EXPLAIN_PROMPT) : setSelecting(true))}
            onDescribe={() => submit(range ? DESCRIBE_PROMPT : `Describe the current setup on ${symbol} ${tf}: trend, momentum, volatility and key levels.`)}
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
              onRetry={() => copilot.retry(m.id, range)}
              onProposal={(pid, state) => copilot.setProposalState(m.id, pid, state)}
              canRetry={canSend}
            />
          ))}
        </div>
      </Body>

      <p className="sr-only" aria-live="polite">
        {streaming ? "The analyst is answering." : messages.length ? "Answer ready." : ""}
      </p>

      {ready && (
        <>
          {outOfCredits && credits && (
            <div className={styles.notice} role="status">
              You&apos;ve used this month&apos;s AI credits. They reset on {new Date(credits.resetsAt).toLocaleDateString()}.
            </div>
          )}
          <div className={styles.composer}>
            <textarea
              ref={inputRef}
              className={styles.input}
              rows={1}
              value={draft}
              maxLength={4000}
              placeholder={range ? "Ask about the selected range…" : `Ask about ${symbol}…`}
              aria-label="Message the AI analyst"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              disabled={outOfCredits}
            />
            {streaming ? (
              <button className={`${styles.send} ${styles.stop}`} onClick={copilot.stop} aria-label="Stop answering" title="Stop">
                <AiIcon name="stop" size={16} />
              </button>
            ) : (
              <button className={styles.send} onClick={() => submit()} disabled={!canSend || !draft.trim()} aria-label="Send" title="Send (Enter)">
                <AiIcon name="send" size={16} />
              </button>
            )}
          </div>
          <span className={styles.hint}>Enter to send · Shift+Enter for a new line · each question uses 1 credit</span>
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
      <div className={styles.skeletonStack} aria-busy="true" aria-label="Loading AI Copilot">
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
          <button className="btn small" onClick={onRetryStatus}>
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
  if (!status.status.signedIn) {
    return (
      <div className="empty-state">
        Sign in to use the AI analyst. Questions use monthly credits from your plan, so it needs an account.
        <div style={{ marginTop: "var(--s-3)" }}>
          <button className="btn small" onClick={onRetryStatus}>
            I&apos;ve signed in
          </button>
        </div>
      </div>
    );
  }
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
    { title: "Explain this move", hint: p.rangeLabel ?? "Select a range on the chart first", run: p.onExplain, armsTool: !p.hasRange },
    { title: "Describe this setup", hint: "Trend, momentum, volatility and key levels", run: p.onDescribe },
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
          <button key={s.title} className={styles.suggestion} onClick={s.run} disabled={p.disabled && !s.armsTool}>
            <AiIcon name="spark" size={16} />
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
  onProposal,
  canRetry,
}: {
  m: ChatMessage;
  onRetry: () => void;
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
        <AiIcon name="spark" size={13} /> Analyst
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
        ) : (
          <StrategyCard key={p.id} spec={p.proposal.data} state={p.state} onState={(s) => s !== "pending" && onProposal(p.id, s)} />
        ),
      )}
      {m.error && (
        <div className={styles.error} role="alert">
          <span>{m.error}</span>
          {canRetry && (
            <button className="btn small" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      )}
    </article>
  );
}
