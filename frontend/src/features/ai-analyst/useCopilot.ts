"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { loadJson, saveJson } from "@/lib/storage";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import type { Interval } from "@/lib/types";
import { fetchAiStatus, streamChat, type AiStatus, type ChatStreamEvent, type Credits } from "./api";
import { isProposal, type Proposal } from "./spec";
import type { RangeSelection } from "./store";

const STORAGE_KEY = "tradeview:ai-chat";
const KEEP_MESSAGES = 40;
/** Prior turns sent with each request (the API accepts up to 40 messages). */
const HISTORY_TURNS = 20;
const MAX_CONTENT = 8000;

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

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  /** The chart range a user message was asked about. */
  range?: Pick<RangeSelection, "from" | "to" | "bars" | "interval">;
  tools?: ToolActivity[];
  proposals?: ProposalItem[];
  notices?: string[];
  error?: string;
  streaming?: boolean;
}

export type StatusState = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; status: AiStatus };

const uid = () => Math.random().toString(36).slice(2, 10);

function restore(): ChatMessage[] {
  const saved = loadJson<{ messages?: unknown }>(STORAGE_KEY, {});
  if (!Array.isArray(saved.messages)) return [];
  return (saved.messages as ChatMessage[])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ ...m, streaming: false, proposals: m.proposals?.filter((p) => isProposal(p.proposal)) }));
}

function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) return "Your session ended. Sign in again to use the AI analyst.";
    return err.message;
  }
  if (err instanceof TypeError) return "Couldn't reach the server. Check your connection and try again.";
  return "Something went wrong. Try again.";
}

/** Conversation state, streaming and persistence for the AI Copilot panel. */
export function useCopilot(symbol: string, interval: Interval) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hydrated, setHydrated] = useState(false);
  const [status, setStatus] = useState<StatusState>({ kind: "loading" });
  const abortRef = useRef<AbortController | null>(null);
  const messagesRef = useRef(messages);
  messagesRef.current = messages;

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
    setMessages(restore());
    setHydrated(true);
    const ctrl = new AbortController();
    void loadStatus(ctrl.signal);
    const off = onRemoteStateApplied((keys) => {
      if (keys.includes(STORAGE_KEY) && !abortRef.current) setMessages(restore());
    });
    return () => {
      ctrl.abort();
      off();
      abortRef.current?.abort();
    };
  }, [loadStatus]);

  useEffect(() => {
    if (!hydrated || messages.some((m) => m.streaming)) return;
    saveJson(STORAGE_KEY, { messages: messages.slice(-KEEP_MESSAGES) });
  }, [hydrated, messages]);

  const setCredits = useCallback((credits: Credits) => {
    setStatus((s) => (s.kind === "ready" ? { kind: "ready", status: { ...s.status, credits } } : s));
  }, []);

  const patch = useCallback((id: string, fn: (m: ChatMessage) => ChatMessage) => {
    setMessages((list) => list.map((m) => (m.id === id ? fn(m) : m)));
  }, []);

  const apply = useCallback(
    (id: string, e: ChatStreamEvent) => {
      switch (e.type) {
        case "meta":
        case "done":
          setCredits(e.credits);
          return;
        case "text":
          return patch(id, (m) => ({ ...m, content: m.content + e.delta }));
        case "tool":
          return patch(id, (m) => {
            const tools = m.tools ?? [];
            const next = { id: e.id, name: e.name, status: e.status, summary: e.summary };
            return { ...m, tools: tools.some((t) => t.id === e.id) ? tools.map((t) => (t.id === e.id ? next : t)) : [...tools, next] };
          });
        case "proposal":
          if (!isProposal(e.proposal)) return;
          return patch(id, (m) => ({ ...m, proposals: [...(m.proposals ?? []), { id: uid(), proposal: e.proposal, state: "pending" }] }));
        case "notice":
          return patch(id, (m) => ({ ...m, notices: [...(m.notices ?? []), e.message] }));
        case "error":
          if (e.credits) setCredits(e.credits);
          return patch(id, (m) => ({ ...m, error: e.message }));
      }
    },
    [patch, setCredits],
  );

  const send = useCallback(
    async (prompt: string, range: RangeSelection | null) => {
      const text = prompt.trim();
      if (!text || abortRef.current) return;
      const useRange = range && range.symbol === symbol && range.interval === interval ? range : null;
      const user: ChatMessage = {
        id: uid(),
        role: "user",
        content: text.slice(0, MAX_CONTENT),
        range: useRange ? { from: useRange.from, to: useRange.to, bars: useRange.bars, interval: useRange.interval } : undefined,
      };
      const assistant: ChatMessage = { id: uid(), role: "assistant", content: "", streaming: true };
      const history = messagesRef.current
        .filter((m) => m.content.trim() && !m.error)
        .slice(-HISTORY_TURNS)
        .map((m) => ({ role: m.role, content: m.content.slice(0, MAX_CONTENT) }));
      // The API expects user/assistant turns; drop a leading assistant turn left by the slice.
      while (history[0]?.role === "assistant") history.shift();
      setMessages((list) => [...list, user, assistant]);

      const ctrl = new AbortController();
      abortRef.current = ctrl;
      try {
        await streamChat(
          {
            messages: [...history, { role: "user", content: user.content }],
            context: { symbol, interval, range: useRange ? { from: useRange.from, to: useRange.to } : undefined },
          },
          (e) => apply(assistant.id, e),
          ctrl.signal,
        );
      } catch (err) {
        if (ctrl.signal.aborted) {
          patch(assistant.id, (m) => ({ ...m, notices: [...(m.notices ?? []), "Stopped."] }));
        } else {
          patch(assistant.id, (m) => ({ ...m, error: errorMessage(err) }));
          if (err instanceof ApiError && (err.status === 401 || err.status === 402 || err.status === 503)) void loadStatus();
        }
      } finally {
        abortRef.current = null;
        patch(assistant.id, (m) => ({ ...m, streaming: false }));
      }
    },
    [symbol, interval, apply, patch, loadStatus],
  );

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /** Removes a failed exchange and asks again. */
  const retry = useCallback(
    (assistantId: string, range: RangeSelection | null) => {
      const list = messagesRef.current;
      const i = list.findIndex((m) => m.id === assistantId);
      const question = list[i - 1];
      if (i < 1 || question?.role !== "user") return;
      setMessages(list.slice(0, i - 1));
      messagesRef.current = list.slice(0, i - 1);
      void send(question.content, range);
    },
    [send],
  );

  const setProposalState = useCallback(
    (messageId: string, proposalId: string, state: ProposalItem["state"]) =>
      patch(messageId, (m) => ({ ...m, proposals: m.proposals?.map((p) => (p.id === proposalId ? { ...p, state } : p)) })),
    [patch],
  );

  const clear = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
  }, []);

  const streaming = messages.some((m) => m.streaming);
  return { messages, status, streaming, send, stop, retry, clear, setProposalState, reloadStatus: loadStatus };
}
