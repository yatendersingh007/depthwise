"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { isChartsOnly, isWidgetOnly } from "@/lib/markets";
import { loadJson, saveJson } from "@/lib/storage";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import type { Interval } from "@/lib/types";
import { fetchAiStatus, sendFeedback, streamChat, type AiStatus, type AnswerRating, type ChatContext, type ChatStreamEvent, type Credits } from "./api";
import type { AnsweredBy } from "./byok";
import { isProposal, type Proposal } from "./spec";
import type { RangeSelection } from "./store";
import { THREADS_KEY, fileThread, sanitizeThreads, takeThread, type ChatThread } from "./threads";

const STORAGE_KEY = "tradeview:ai-chat";
const KEEP_MESSAGES = 40;
/** Prior turns sent with each request (the API accepts up to 40 messages). */
const HISTORY_TURNS = 20;
const MAX_CONTENT = 8000;

/** Why a question about a widget-only symbol (Indian or US markets shown through widgets) is not sent. */
/** Indian market data (Dhan) is licensed for the chart only: never sent to the AI analyst. */
export const AI_CHARTS_ONLY_NOTE = "Not available for Indian market data: the AI analyst can't read Indian charts.";

export const AI_WIDGET_ONLY_NOTE = "This symbol is shown through a third-party widget only, so the AI analyst has no data of ours to read for it.";

export interface ToolActivity {
  id: string;
  name: string;
  status: "running" | "done" | "error";
  summary?: string;
}

export interface ProposalItem {
  id: string;
  proposal: Proposal;
  state: "pending" | "accepted" | "dismissed";
}

/** What an answer was based on, shown under it ("data used"). */
export interface DataUsed {
  symbol: string;
  interval: Interval;
  /** A selected range (open times of first and last bar, and its bar count). */
  range?: { from: number; to: number; bars: number };
  /** The bars on screen were sent (open times of first and last bar). */
  visible?: { from: number; to: number };
  /** Legend labels of the indicators that were on the chart. */
  indicators?: string[];
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** The chart range a user message was asked about. */
  range?: Pick<RangeSelection, "from" | "to" | "bars" | "interval">;
  /** Assistant answers: the chart data the request carried. */
  used?: DataUsed;
  tools?: ToolActivity[];
  proposals?: ProposalItem[];
  notices?: string[];
  error?: string;
  streaming?: boolean;
  /** The user's rating of an answer. */
  feedback?: AnswerRating;
  /** Answers given with the user's own provider key: which provider and model, and the tokens it reported. */
  answeredBy?: AnsweredBy;
}

/** Extra chart context for one request. */
export interface SendExtras {
  visible?: { from: number; to: number };
  indicators?: string[];
}

export type StatusState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; status: AiStatus };

const uid = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");

const validMessages = (raw: unknown): ChatMessage[] =>
  Array.isArray(raw)
    ? (raw as ChatMessage[])
        .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
        .map((m) => ({ ...m, streaming: false, proposals: m.proposals?.filter((p) => isProposal(p.proposal)) }))
    : [];

function restore(): { messages: ChatMessage[]; threadId: string } {
  const saved = loadJson<{ messages?: unknown; threadId?: unknown }>(STORAGE_KEY, {});
  const threadId = typeof saved.threadId === "string" && /^[a-z0-9]{4,40}$/i.test(saved.threadId) ? saved.threadId : uid();
  return { messages: validMessages(saved.messages), threadId };
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return "Your session ended. Sign in again to use the AI analyst.";
    return err.message;
  }
  if (err instanceof TypeError) return "Couldn't reach the server. Check your connection and try again.";
  return "Something went wrong. Try again.";
}

/**
 * One stream event applied to the answer being written (pure; credits are handled by the caller).
 * `newId` names a proposal card.
 */
export function messageAfter(m: ChatMessage, e: ChatStreamEvent, newId: () => string = uid): ChatMessage {
  switch (e.type) {
    case "text":
      return { ...m, content: m.content + e.delta };
    case "tool": {
      const tools = m.tools ?? [];
      const next = { id: e.id, name: e.name, status: e.status, summary: e.summary };
      return { ...m, tools: tools.some((t) => t.id === e.id) ? tools.map((t) => (t.id === e.id ? next : t)) : [...tools, next] };
    }
    case "proposal":
      return isProposal(e.proposal) ? { ...m, proposals: [...(m.proposals ?? []), { id: newId(), proposal: e.proposal, state: "pending" }] } : m;
    case "notice":
      return { ...m, notices: [...(m.notices ?? []), e.message] };
    case "error":
      return { ...m, error: e.message };
    case "meta":
      // Only own-key answers name a provider; plan answers never say which model answered.
      return e.using === "own_key" && e.provider
        ? { ...m, answeredBy: { provider: e.provider, ...(e.model ? { model: e.model } : {}), ...(e.effort ? { effort: e.effort } : {}) } }
        : m;
    case "done":
      return e.usage && m.answeredBy ? { ...m, answeredBy: { ...m.answeredBy, usage: e.usage } } : m;
    default:
      return m;
  }
}

/** The request context and the matching "data used" record for one question. */
export function buildContext(symbol: string, interval: Interval, range: RangeSelection | null, extras: SendExtras = {}): { context: ChatContext; used: DataUsed } {
  const useRange = range && range.symbol === symbol && range.interval === interval ? range : null;
  const indicators = extras.indicators ?? [];
  const context: ChatContext = { symbol, interval, indicators };
  const used: DataUsed = { symbol, interval, indicators };
  if (useRange) {
    context.range = { from: useRange.from, to: useRange.to };
    used.range = { from: useRange.from, to: useRange.to, bars: useRange.bars };
  } else if (extras.visible) {
    context.visible = { ...extras.visible };
    used.visible = { ...extras.visible };
  }
  return { context, used };
}

/**
 * What a Retry sends: the first attempt's range and visible window while the chart still shows
 * that symbol and timeframe; otherwise the current selection or the current visible bars, never
 * the old chart's window (its times mean nothing on another symbol or timeframe).
 */
export function retryRequest(
  failed: Pick<ChatMessage, "used">,
  question: Pick<ChatMessage, "range">,
  symbol: string,
  interval: Interval,
  range: RangeSelection | null,
  currentVisible?: { from: number; to: number },
): { range: RangeSelection | null; extras: SendExtras } {
  const sameChart = failed.used?.symbol === symbol && failed.used?.interval === interval;
  const indicators = failed.used?.indicators;
  if (!sameChart) return { range, extras: { indicators, visible: failed.used?.visible && !range ? currentVisible : undefined } };
  const original: RangeSelection | null = question.range
    ? { symbol, interval, from: question.range.from, to: question.range.to, bars: question.range.bars, changePct: 0, high: 0, low: 0 }
    : range;
  return { range: original, extras: { indicators, visible: failed.used?.visible } };
}

/** Conversation state, streaming, earlier conversations and persistence for the AI analyst panel. */
export function useCopilot(symbol: string, interval: Interval) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [threadId, setThreadId] = useState("");
  const [threads, setThreadsState] = useState<ChatThread[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [status, setStatus] = useState<StatusState>({ kind: "loading" });
  const abortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;

  const loadStatus = useCallback(async (signal?: AbortSignal) => {
    setStatus((s) => (s.kind === "ready" ? s : { kind: "loading" }));
    try {
      setStatus({ kind: "ready", status: await fetchAiStatus(signal) });
    } catch (err) {
      if (signal?.aborted) return;
      setStatus({ kind: "error", message: errorMessage(err) });
    }
  }, []);

  useEffect(() => {
    const saved = restore();
    setMessages(saved.messages);
    setThreadId(saved.threadId);
    setThreadsState(sanitizeThreads(loadJson<unknown>(THREADS_KEY, [])));
    setHydrated(true);
    const ctrl = new AbortController();
    void loadStatus(ctrl.signal);
    const off = onRemoteStateApplied((keys) => {
      if (keys.includes(STORAGE_KEY) && !abortRef.current) {
        const next = restore();
        setMessages(next.messages);
        setThreadId(next.threadId);
      }
      if (keys.includes(THREADS_KEY)) setThreadsState(sanitizeThreads(loadJson<unknown>(THREADS_KEY, [])));
    });
    return () => {
      ctrl.abort();
      off();
      abortRef.current?.abort();
    };
  }, [loadStatus]);

  useEffect(() => {
    if (!hydrated || messages.some((m) => m.streaming)) return;
    saveJson(STORAGE_KEY, { messages: messages.slice(-KEEP_MESSAGES), threadId });
  }, [hydrated, messages, threadId]);

  const setThreads = useCallback((next: ChatThread[]) => {
    threadsRef.current = next;
    setThreadsState(next);
    saveJson(THREADS_KEY, next);
  }, []);

  const setCredits = useCallback((credits: Credits) => {
    setStatus((s) => (s.kind === "ready" ? { kind: "ready", status: { ...s.status, credits } } : s));
  }, []);

  const patch = useCallback((id: string, fn: (m: ChatMessage) => ChatMessage) => {
    setMessages((list) => list.map((m) => (m.id === id ? fn(m) : m)));
  }, []);

  const apply = useCallback(
    (id: string, e: ChatStreamEvent) => {
      if (e.type === "meta" || e.type === "done") setCredits(e.credits);
      if (e.type === "error" && e.credits) setCredits(e.credits);
      patch(id, (m) => messageAfter(m, e));
    },
    [patch, setCredits],
  );

  /** Sends a question with the chart context; returns false when it could not start (empty, or an answer is streaming). */
  const send = useCallback(
    async (prompt: string, range: RangeSelection | null, extras: SendExtras = {}): Promise<boolean> => {
      const text = prompt.trim();
      if (!text || abortRef.current) return false;
      // data-lic-11: a widget-only symbol has no feed of ours; never send it for analysis.
      if (isWidgetOnly(symbol) || isChartsOnly(symbol)) {
        const error = isChartsOnly(symbol) ? AI_CHARTS_ONLY_NOTE : AI_WIDGET_ONLY_NOTE;
        setMessages((list) => [...list, { id: uid(), role: "user", content: text.slice(0, MAX_CONTENT) }, { id: uid(), role: "assistant", content: "", error }]);
        return true;
      }
      const { context, used } = buildContext(symbol, interval, range, extras);
      const user: ChatMessage = {
        id: uid(),
        role: "user",
        content: text.slice(0, MAX_CONTENT),
        range: used.range ? { ...used.range, interval } : undefined,
      };
      const assistant: ChatMessage = { id: uid(), role: "assistant", content: "", streaming: true, used };
      const history = messagesRef.current
        .filter((m) => m.content.trim() && !m.error)
        .slice(-HISTORY_TURNS)
        .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CONTENT) }));
      // The API expects user/assistant turns; drop a leading assistant turn left by the slice.
      while (history[0]?.role === "assistant") history.shift();
      setMessages((list) => [...list, user, assistant]);

      const ctrl = new AbortController();
      abortRef.current = ctrl;
      void (async () => {
        try {
          await streamChat({ messages: [...history, { role: "user", content: user.content }], context }, (e) => apply(assistant.id, e), ctrl.signal);
        } catch (err) {
          if (ctrl.signal.aborted) {
            patch(assistant.id, (m) => ({ ...m, notices: [...(m.notices ?? []), "Stopped."] }));
          } else {
            patch(assistant.id, (m) => ({ ...m, error: errorMessage(err) }));
            if (err instanceof ApiError && (err.status === 401 || err.status === 402 || err.status === 503)) void loadStatus();
          }
        } finally {
          if (abortRef.current === ctrl) abortRef.current = null;
          patch(assistant.id, (m) => ({ ...m, streaming: false }));
        }
      })();
      return true;
    },
    [symbol, interval, apply, patch, loadStatus],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /** The question a failed answer was for (so Retry, or "Edit question", keeps the exact prompt). */
  const questionFor = useCallback((assistantId: string): ChatMessage | null => {
    const list = messagesRef.current;
    const i = list.findIndex((m) => m.id === assistantId);
    const question = list[i - 1];
    return i >= 1 && question?.role === "user" ? question : null;
  }, []);

  /**
   * Asks a failed question again with the same text and the same chart context. The failed
   * exchange is replaced only once the new request can start, so nothing is lost if it can't.
   */
  const retry = useCallback(
    (assistantId: string, range: RangeSelection | null, currentVisible?: { from: number; to: number }) => {
      if (abortRef.current) return;
      const list = messagesRef.current;
      const i = list.findIndex((m) => m.id === assistantId);
      const question = questionFor(assistantId);
      if (!question) return;
      const req = retryRequest(list[i], question, symbol, interval, range, currentVisible);
      const remaining = list.filter((m) => m.id !== question.id && m.id !== assistantId);
      messagesRef.current = remaining;
      setMessages(remaining);
      void send(question.content, req.range, req.extras);
    },
    [send, questionFor, symbol, interval],
  );

  const setProposalState = useCallback(
    (messageId: string, proposalId: string, state: ProposalItem["state"]) =>
      patch(messageId, (m) => ({ ...m, proposals: m.proposals?.map((p) => (p.id === proposalId ? { ...p, state } : p)) })),
    [patch],
  );

  /** Rates an answer (or, with the same rating again, withdraws it). Saved with the chat; sent to the server when signed in. */
  const rate = useCallback(
    (messageId: string, rating: AnswerRating) => {
      const m = messagesRef.current.find((x) => x.id === messageId);
      if (!m || m.role !== "assistant") return;
      const next = m.feedback === rating ? undefined : rating;
      patch(messageId, (x) => ({ ...x, feedback: next }));
      void sendFeedback({
        answerId: messageId,
        rating: next ?? null,
        symbol: m.used?.symbol,
        interval: m.used?.interval,
        tools: [...new Set((m.tools ?? []).map((t) => t.name).filter((n) => /^[a-z_]{1,40}$/.test(n)))].slice(0, 12),
      }).catch(() => {
        // Ratings are best effort: the local mark stays even when the server can't be reached.
      });
    },
    [patch],
  );

  /** Files the open conversation in the history and starts an empty one. */
  const newChat = useCallback(() => {
    abortRef.current?.abort();
    setThreads(fileThread(threadsRef.current, { id: threadIdRef.current || uid(), messages: messagesRef.current, symbol, interval }));
    setThreadId(uid());
    setMessages([]);
  }, [setThreads, symbol, interval]);

  /** Opens an earlier conversation; the open one is filed first. */
  const openThread = useCallback(
    (id: string) => {
      if (id === threadIdRef.current) return;
      abortRef.current?.abort();
      const filed = fileThread(threadsRef.current, { id: threadIdRef.current || uid(), messages: messagesRef.current, symbol, interval });
      const taken = takeThread(filed, id);
      if (!taken) return;
      setThreads(taken.rest);
      setThreadId(taken.thread.id);
      setMessages(taken.thread.messages.map((m) => ({ ...m, streaming: false })));
    },
    [setThreads, symbol, interval],
  );

  const deleteThread = useCallback((id: string) => setThreads(threadsRef.current.filter((t) => t.id !== id)), [setThreads]);

  const streaming = messages.some((m) => m.streaming);
  return { messages, status, streaming, send, stop, retry, questionFor, newChat, openThread, deleteThread, threads, threadId, rate, setProposalState, reloadStatus: loadStatus };
}
