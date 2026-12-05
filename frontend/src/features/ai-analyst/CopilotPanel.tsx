"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "@/components/shell/Icon";
import { useAuth } from "@/hooks/useAuth";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { formatPct, formatTime } from "@/lib/format";
import { instanceLabels } from "@/lib/indicatorModel";
import { loadJson, saveJson } from "@/lib/storage";
import { intervalLabel } from "@/lib/types";
import { isChartsOnly } from "@/lib/markets";
import { useWorkspace } from "@/lib/workspace";
import { sendVerificationEmail } from "@/features/account-ui/api";
import { contextIndicators, onByokChange } from "./api";
import { aiUnavailableMessage, answeredByLine } from "./byok";
import ConnectOpenRouter from "./ConnectOpenRouter";
import { analystAccess } from "./freeRequest";
import { dataUsedLine } from "./dataUsed";
import { AI_PANEL_KEY, AI_RANGE_KEY, escapeStep } from "./keys";
import { Markdown } from "./Markdown";
import { AlertCard, DrawingsCard, StrategyCard } from "./ProposalCards";
import { clearRequest, leavePanel, selectRange, setSelecting, setSelection, useComposerFocusRequest, useCopilotStore } from "./store";
import { recentChange, suggestionsFor, type Suggestion } from "./suggestions";
import { searchThreads, type ChatThread } from "./threads";
import { useCopilot, type ChatMessage } from "./useCopilot";
import styles from "./ai.module.css";

const DISCLAIMER = "AI analysis of market data, not financial advice. It can be wrong; verify before you trade.";
/** The short reminder under every answer. */
const ANSWER_NOTE = "Analysis, not advice. Check the numbers before you trade.";
/** The unsent question survives a sign-in gate, an error and a reload. */
const DRAFT_KEY = "tradeview:ai-draft";
const MAX_DRAFT = 4000;

/** A signed % change with a neutral direction mark (AI UI never uses the price up/down colors). */
function Change({ pct }: { pct: number }) {
  return (
    <span className={styles.change}>
      <Icon name={pct > 0 ? "arrowUp" : pct < 0 ? "arrowDown" : "flat"} size={10} />
      <span className="num">{formatPct(pct)}</span>
    </span>
  );
}

/** "1 free answer left", shown only while the account still has its one free answer. */
function FreePill({ className = "" }: { className?: string }) {
  return (
    <span className={`${styles.credits} ${className}`} title="Every account gets one free answer. After that, answers use your own AI key.">
      <span className="num">1</span> free answer left
    </span>
  );
}

/** The AI analyst sidebar panel: conversation, suggestions, earlier chats, chart context and composer. */
export default function AnalystPanel() {
  const ws = useWorkspace();
  const auth = useAuth();
  const { symbol, interval } = ws;
  const { selecting, selection, request } = useCopilotStore();
  const focusRequest = useComposerFocusRequest();
  const copilot = useCopilot(symbol, interval);
  const { messages, status, streaming, send, reloadStatus } = copilot;
  const [draft, setDraftState] = useState("");
  const [confirmSend, setConfirmSend] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const sendConfirmLink = async () => {
    setConfirmSend("sending");
    try {
      const res = await sendVerificationEmail();
      if (res.verified) void reloadStatus();
      setConfirmSend("sent");
    } catch {
      setConfirmSend("error");
    }
  };
  const [historyOpen, setHistoryOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const historyBtn = useRef<HTMLButtonElement>(null);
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

  // The panel chord (Alt+Y) asks for the message box once the tab is showing.
  useEffect(() => {
    if (focusRequest === 0) return;
    setHistoryOpen(false);
    const frame = requestAnimationFrame(() => {
      const box = inputRef.current;
      if (box && !box.disabled) box.focus();
      else panelRef.current?.querySelector<HTMLElement>("button:not([disabled])")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest]);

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
  // Saving, toggling or removing an own key in Settings → AI rechecks it too.
  useEffect(() => onByokChange(() => void reloadStatus()), [reloadStatus]);

  const range = selection && selection.symbol === symbol && selection.interval === interval ? selection : null;
  const enabled = status.kind === "ready" && status.status.enabled;
  const signedIn = status.kind === "ready" && status.status.signedIn;
  const ready = enabled && signedIn;
  const free = status.kind === "ready" ? status.status.free : null;
  const byok = status.kind === "ready" ? status.status.byok : null;
  const access = analystAccess(free, byok);
  const freeLeft = access?.kind === "free_left";
  // With their own key saved, a user keeps asking once the free answer is used.
  const ownKeyAnswers = access?.ownKeyAnswers ?? false;
  // Indian (charts-only) markets are never sent to the analyst.
  const indian = isChartsOnly(symbol);
  const blocked = Boolean(access?.blocked) || indian;
  const ownProvider = byok?.provider || "AI provider";
  const canSend = ready && !streaming && !blocked;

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
    setHistoryOpen(false);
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

  /** Layered Escape for the whole panel (see escapeStep). It never reaches the chart's own Escape. */
  const onPanelKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.nativeEvent.isComposing || e.defaultPrevented) return;
    e.preventDefault();
    e.stopPropagation();
    switch (escapeStep({ historyOpen, streaming, selecting, hasRange: !!range })) {
      case "closeHistory":
        setHistoryOpen(false);
        requestAnimationFrame(() => historyBtn.current?.focus());
        return;
      case "stop":
        copilot.stop();
        return;
      case "cancelSelect":
        setSelecting(false);
        return;
      case "clearRange":
        setSelection(null);
        return;
      case "leave":
        leavePanel();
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

  const run = (s: Suggestion) => {
    if (s.action.kind === "arm") setSelecting(true);
    else if (s.action.kind === "prefill") prefill(s.action.text);
    else submit(s.action.prompt, s.action.withVisible);
  };

  const pickVisibleRange = () => {
    const handle = ws.chart;
    const visible = handle?.chart.timeScale().getVisibleLogicalRange();
    if (!handle || !visible) return;
    const picked = selectRange(handle.candles(), visible.from, visible.to, handle.symbol, handle.interval);
    if (picked) setSelection(picked);
  };

  const newChat = () => {
    copilot.newChat();
    setSelection(null);
    setHistoryOpen(false);
    inputRef.current?.focus();
  };

  const tf = intervalLabel(interval);
  const position = ws.trading.account.positions[symbol];
  const suggestions = suggestionsFor({
    symbol,
    tf,
    range: range ? { bars: range.bars } : null,
    indicators,
    position: position ? { qty: position.qty, avgPrice: position.avgPrice } : null,
  });
  const change = ws.chart && ws.chart.symbol === symbol && ws.chart.interval === interval ? recentChange(ws.chart.candles()) : null;

  return (
    <div ref={panelRef} className={styles.panel} data-ai-panel="" onKeyDown={onPanelKey}>
      <div className={styles.top}>
        <header className={styles.header}>
          <span className={styles.brand} aria-hidden>
            <Icon name="analyst" size={16} />
          </span>
          <div className={styles.titles}>
            <span className={styles.title}>AI Analyst</span>
            <span className={styles.subtitle}>
              Reads this chart&apos;s market data · <kbd>{AI_PANEL_KEY.label}</kbd>
            </span>
          </div>
          {freeLeft && <FreePill className={styles.creditsInline} />}
          <button
            ref={historyBtn}
            type="button"
            className="icon-btn ghost small"
            aria-pressed={historyOpen}
            aria-controls="ai-history"
            aria-label={`Earlier chats (${copilot.threads.length})`}
            title="Earlier chats"
            onClick={() => setHistoryOpen((o) => !o)}
          >
            <Icon name="history" size={16} />
          </button>
          <button
            type="button"
            className="btn small"
            onClick={newChat}
            disabled={messages.length === 0 && !range}
            title="Start a new conversation (this one moves to Earlier chats; the selected range is cleared)"
          >
            <Icon name="plus" size={14} /> New chat
          </button>
        </header>
        {/* A narrow panel has no room for the pill beside the title: it gets its own row (ai.module.css swaps them). */}
        {freeLeft && (
          <div className={styles.creditsRow}>
            <FreePill />
          </div>
        )}
      </div>

      <p className={styles.disclaimer}>{DISCLAIMER}</p>

      {historyOpen ? (
        <History
          threads={copilot.threads}
          onOpen={(id) => {
            copilot.openThread(id);
            setHistoryOpen(false);
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
          onDelete={copilot.deleteThread}
          onClose={() => {
            setHistoryOpen(false);
            historyBtn.current?.focus();
          }}
        />
      ) : (
        <>
          <div className={styles.context} aria-label="Chart context">
            <span className={styles.ctxChip}>
              {symbol} · {tf}
            </span>
            {range ? (
              <span className={styles.rangeChip}>
                <span>
                  <span className="num">{range.bars}</span> bars · <span className="num">{formatTime(range.from)}</span> → <span className="num">{formatTime(range.to)}</span>{" "}
                  <Change pct={range.changePct} />
                </span>
                <button type="button" onClick={() => setSelection(null)} aria-label="Clear selected range" title="Clear selected range (Esc)">
                  <Icon name="close" size={13} />
                </button>
              </span>
            ) : (
              <>
                <button
                  type="button"
                  className={styles.ctxAction}
                  aria-pressed={selecting}
                  onClick={() => setSelecting(!selecting)}
                  title={`Explain selection: drag across the chart (${AI_RANGE_KEY.label})`}
                >
                  <Icon name="range" size={14} /> {selecting ? "Selecting…" : "Select range"}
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
                symbol={symbol}
                tf={tf}
                change={change}
                indicatorCount={indicators.length}
                suggestions={suggestions}
                onRun={run}
              />
            }
          >
            <div
              ref={logRef}
              className={styles.log}
              role="log"
              aria-label="Conversation"
              aria-live="polite"
              aria-relevant="additions text"
              aria-busy={streaming || undefined}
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
                  onRate={(rating) => copilot.rate(m.id, rating)}
                  canRetry={canSend}
                />
              ))}
            </div>
          </Body>
        </>
      )}

      {enabled && (
        <>
          {!signedIn && (
            <div className={styles.notice} role="status">
              <span>Sign in to ask the analyst. Every account gets one free answer. Anything you&apos;ve typed is kept.</span>
              <span className={styles.gateActions}>
                <button type="button" className="btn small" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn, { mode: "signin" })}>
                  Sign in
                </button>
                <button type="button" className="btn small" onClick={() => void reloadStatus()}>
                  I&apos;ve signed in
                </button>
              </span>
            </div>
          )}
          {indian && (
            <div className={styles.notice} role="status" data-testid="ai-charts-only">
              Not available for Indian market data. Ask AI works on the crypto markets; switch the chart to one to ask about it.
            </div>
          )}
          {signedIn && !indian && access?.kind === "confirm_email" && (
            <div className={styles.notice} role="status" data-testid="ai-confirm-email">
              <span>Confirm your email address to use your free AI answer. We sent a link when you signed up, and you can send another.</span>
              <span className={styles.gateActions}>
                <button type="button" className="btn small" disabled={confirmSend === "sending" || confirmSend === "sent"} onClick={() => void sendConfirmLink()}>
                  {confirmSend === "sent" ? "Link sent" : confirmSend === "sending" ? "Sending…" : "Send the link"}
                </button>
                <button type="button" className="btn small" onClick={() => void reloadStatus()}>
                  I&apos;ve confirmed
                </button>
              </span>
              {confirmSend === "error" && <span role="alert">Couldn&apos;t send it right now. Try again in a minute.</span>}
            </div>
          )}
          {signedIn && !indian && access && access.blocked && access.kind !== "confirm_email" && (
            <div className={styles.notice} role="status" data-testid="ai-needs-key">
              <span>
                {access.paused
                  ? "The free AI answer is paused for now."
                  : "You've used your free AI answer."}{" "}
                {byok?.available
                  ? "To keep asking, connect your own AI account or add a key for a provider (Anthropic, OpenAI, OpenRouter and others). Your provider bills you directly for what you use. Your question is kept."
                  : "Your question is kept."}
              </span>
              {byok?.available && (
                <span className={styles.gateActions}>
                  <ConnectOpenRouter />
                  <button type="button" className="btn small" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.settings, { tab: "ai" })}>
                    Add an AI provider key
                  </button>
                  <button type="button" className="btn small" disabled title="Coming soon" aria-label="Top up credit (coming soon)">
                    Top up credit
                  </button>
                </span>
              )}
            </div>
          )}
          {signedIn && ownKeyAnswers && !freeLeft && !byok?.alwaysUse && (
            <div className={styles.notice} role="status">
              Your free answer is used, so answers now use your own {ownProvider} key (billed by {ownProvider} to your account).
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
              aria-keyshortcuts={AI_PANEL_KEY.label}
              aria-describedby={!signedIn || blocked ? undefined : "ai-composer-hint"}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              disabled={!signedIn || blocked}
            />
            {streaming ? (
              <button type="button" className={`${styles.send} ${styles.stop}`} onClick={copilot.stop} aria-label="Stop answering" title="Stop (Esc)">
                <Icon name="stop" size={16} />
              </button>
            ) : (
              <button type="button" className={styles.send} onClick={() => submit()} disabled={!canSend || !draft.trim()} aria-label="Send" title="Send (Enter)">
                <Icon name="send" size={16} />
              </button>
            )}
          </div>
          <span id="ai-composer-hint" className={styles.hint}>
            Enter to send · Shift+Enter for a new line · Esc steps back
            {ownKeyAnswers ? ` · questions use your own ${ownProvider} key` : freeLeft ? " · the first question uses your free answer" : ""}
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
    const off = aiUnavailableMessage(status.status.byok);
    const notice = (
      <div className="empty-state" data-testid="ai-unavailable">
        {off.text}
        {off.hint && <> {off.hint}</>}
      </div>
    );
    // Earlier chats stay readable while the analyst is off: the notice sits above them.
    return empty ? notice : (
      <>
        {notice}
        {children}
      </>
    );
  }
  // Signed out: the suggestions stay visible (disabled) and the gate sits inline above the composer.
  return empty ? <div className={styles.log}>{welcome}</div> : <>{children}</>;
}

/** Empty state: a compact card for the chart on screen and up to four suggestions built from it. */
function Welcome(p: {
  disabled: boolean;
  symbol: string;
  tf: string;
  change: { pct: number; label: string } | null;
  indicatorCount: number;
  suggestions: Suggestion[];
  onRun: (s: Suggestion) => void;
}) {
  return (
    <div className={`empty-state ${styles.welcome}`}>
      <div className={styles.ctxCard} aria-label="This chart">
        <span className="badge">
          {p.symbol} · {p.tf}
        </span>
        {p.change && (
          <span className="badge" title={`Change over the ${p.change.label}`}>
            {p.change.label} <Change pct={p.change.pct} />
          </span>
        )}
        <span className="badge">
          <span className="num">{p.indicatorCount}</span> {p.indicatorCount === 1 ? "indicator" : "indicators"}
        </span>
      </div>
      <p className={styles.welcomeText}>Ask about this chart in plain words. Answers use live market data and the chart&apos;s own indicator math; alerts, strategies and levels come back as cards you confirm.</p>
      <div className={styles.suggestions} role="group" aria-label="Suggestions for this chart">
        {p.suggestions.map((s) => (
          <button
            type="button"
            key={s.id}
            className={styles.suggestion}
            onClick={() => p.onRun(s)}
            disabled={p.disabled && s.action.kind !== "arm" && s.action.kind !== "prefill"}
          >
            <b>{s.title}</b>
            <small>{s.hint}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Earlier conversations, inside the panel: search, open, delete. */
function History({ threads, onOpen, onDelete, onClose }: { threads: readonly ChatThread[]; onOpen: (id: string) => void; onDelete: (id: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const shown = searchThreads(threads, query);
  return (
    <section id="ai-history" className={styles.history} aria-label="Earlier chats">
      {threads.length > 0 && (
        <input
          ref={searchRef}
          autoFocus
          className="input"
          type="search"
          value={query}
          placeholder={`Search ${threads.length} earlier ${threads.length === 1 ? "chat" : "chats"}`}
          aria-label="Search earlier chats"
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {threads.length === 0 ? (
        <div className="empty-state">
          No earlier chats yet. Starting a new chat keeps the current one here.
          <br />
          <button type="button" className="btn small" autoFocus onClick={onClose} style={{ marginTop: "var(--s-3)" }}>
            Back to the chat
          </button>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty-state">
          No earlier chat mentions “{query.trim()}”.
          <br />
          <button
            type="button"
            className="btn small"
            style={{ marginTop: "var(--s-3)" }}
            onClick={() => {
              setQuery("");
              searchRef.current?.focus();
            }}
          >
            Clear search
          </button>
        </div>
      ) : (
        <ul className={styles.threadList}>
          {shown.map((t) => (
            <li key={t.id} className={styles.threadRow}>
              <button type="button" className={`menu-row ${styles.threadOpen}`} onClick={() => onOpen(t.id)}>
                <span className={styles.threadTitle}>{t.title}</span>
                <span className={styles.threadMeta}>
                  {t.symbol} · {intervalLabel(t.interval)} · {new Date(t.updatedAt).toLocaleDateString()} · <span className="num">{t.messages.filter((m) => m.role === "user").length}</span>{" "}
                  {t.messages.filter((m) => m.role === "user").length === 1 ? "question" : "questions"}
                </span>
              </button>
              <button type="button" className="icon-btn ghost small" aria-label={`Delete “${t.title}”`} title="Delete" onClick={() => onDelete(t.id)}>
                <Icon name="trash" size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Message({
  m,
  onRetry,
  onEdit,
  onProposal,
  onRate,
  canRetry,
}: {
  m: ChatMessage;
  onRetry: () => void;
  onEdit: () => void;
  onProposal: (id: string, state: "accepted" | "dismissed") => void;
  onRate: (rating: "helpful" | "wrong") => void;
  canRetry: boolean;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(id);
  }, [copied]);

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
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.content);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  const done = !m.streaming && !!m.content;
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
      {m.answeredBy && !m.streaming && <p className={styles.answeredBy}>{answeredByLine(m.answeredBy)}</p>}
      {done && (
        <div className={styles.answerFoot}>
          <span className={styles.answerNote}>{ANSWER_NOTE}</span>
          <span className={styles.answerTools} role="group" aria-label="This answer">
            <button type="button" className="icon-btn ghost small" onClick={() => void copy()} aria-label={copied ? "Copied" : "Copy answer"} title={copied ? "Copied" : "Copy answer"}>
              <Icon name={copied ? "check" : "copy"} size={14} />
            </button>
            <button
              type="button"
              className="icon-btn ghost small"
              aria-pressed={m.feedback === "helpful"}
              aria-label="Helpful"
              title={m.feedback === "helpful" ? "Marked helpful (click to undo)" : "Helpful"}
              onClick={() => onRate("helpful")}
            >
              <Icon name="helpful" size={14} />
            </button>
            <button
              type="button"
              className="icon-btn ghost small"
              aria-pressed={m.feedback === "wrong"}
              aria-label="Wrong or not useful"
              title={m.feedback === "wrong" ? "Marked wrong (click to undo)" : "Wrong or not useful"}
              onClick={() => onRate("wrong")}
            >
              <Icon name="wrong" size={14} />
            </button>
          </span>
          {m.feedback && (
            <span className={styles.thanks} role="status">
              Thanks, noted.
            </span>
          )}
        </div>
      )}
    </article>
  );
}
