import { TIMEFRAMES, type Interval } from "@/lib/types";
import type { ChatMessage } from "./useCopilot";

/**
 * Earlier conversations of the analyst. The open conversation lives in `tradeview:ai-chat`; every
 * "New chat" files it here (newest first), and opening one from the history list brings it back.
 * Pure functions, so the list logic is tested without React or storage.
 */
export const THREADS_KEY = "tradeview:ai-threads";
export const MAX_THREADS = 20;
/** Messages kept per filed conversation, and characters per message. */
export const KEEP_THREAD_MESSAGES = 30;
export const MAX_THREAD_CONTENT = 6000;
const TITLE_MAX = 60;

export interface ChatThread {
  id: string;
  title: string;
  symbol: string;
  interval: Interval;
  updatedAt: number;
  messages: ChatMessage[];
}

/** A conversation's title: its first question on one line, shortened. */
export function threadTitle(messages: readonly Pick<ChatMessage, "role" | "content">[]): string {
  const first = messages.find((m) => m.role === "user" && m.content.trim());
  if (!first) return "New chat";
  const line = first.content.replace(/\s+/g, " ").trim();
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line;
}

const clip = (m: ChatMessage): ChatMessage => ({ ...m, streaming: false, content: m.content.slice(0, MAX_THREAD_CONTENT) });

/**
 * Files the open conversation (replacing an earlier copy with the same id) at the top of the list.
 * An empty conversation is not filed.
 */
export function fileThread(
  archive: readonly ChatThread[],
  current: { id: string; messages: readonly ChatMessage[]; symbol: string; interval: Interval },
  now = Date.now(),
): ChatThread[] {
  const messages = current.messages.filter((m) => m.content.trim() || m.proposals?.length);
  if (messages.length === 0) return [...archive];
  // The chart the conversation was about: the last answer's data, else the chart it was filed from.
  const used = [...messages].reverse().find((m) => m.used)?.used;
  const thread: ChatThread = {
    id: current.id,
    title: threadTitle(messages),
    symbol: used?.symbol ?? current.symbol,
    interval: used?.interval ?? current.interval,
    updatedAt: now,
    messages: messages.slice(-KEEP_THREAD_MESSAGES).map(clip),
  };
  return [thread, ...archive.filter((t) => t.id !== current.id)].slice(0, MAX_THREADS);
}

/** Takes a conversation out of the list (to open it); null when it is gone. */
export function takeThread(archive: readonly ChatThread[], id: string): { thread: ChatThread; rest: ChatThread[] } | null {
  const thread = archive.find((t) => t.id === id);
  return thread ? { thread, rest: archive.filter((t) => t.id !== id) } : null;
}

/** Conversations whose title, symbol or any message contains every word of the query. */
export function searchThreads(archive: readonly ChatThread[], query: string): ChatThread[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...archive];
  return archive.filter((t) => {
    const text = `${t.title} ${t.symbol} ${t.messages.map((m) => m.content).join(" ")}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

const ID_RE = /^[a-z0-9]{4,40}$/i;

/** Validates the stored list; drops malformed entries and messages. */
export function sanitizeThreads(raw: unknown): ChatThread[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatThread[] = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const r = t as Record<string, unknown>;
    if (typeof r.id !== "string" || !ID_RE.test(r.id) || !Array.isArray(r.messages)) continue;
    const messages = (r.messages as ChatMessage[])
      .filter((m) => m && typeof m === "object" && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .map(clip);
    if (messages.length === 0 || out.some((x) => x.id === r.id)) continue;
    out.push({
      id: r.id,
      title: typeof r.title === "string" && r.title.trim() ? r.title.slice(0, TITLE_MAX) : threadTitle(messages),
      symbol: typeof r.symbol === "string" ? r.symbol.slice(0, 20) : "",
      interval: TIMEFRAMES.some((f) => f.value === r.interval) ? (r.interval as Interval) : "1h",
      updatedAt: Number(r.updatedAt) || 0,
      messages: messages.slice(-KEEP_THREAD_MESSAGES),
    });
    if (out.length >= MAX_THREADS) break;
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}
