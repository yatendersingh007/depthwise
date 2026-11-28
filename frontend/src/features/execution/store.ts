"use client";

import { useSyncExternalStore } from "react";
import { ApiError, WS_URL } from "@/lib/api";
import { CHARTS_ONLY_NOTE, isBinanceSpot, isChartsOnly } from "@/lib/markets";
import type { AuthStatus } from "@/hooks/useAuth";
import * as api from "./api";
import type { Balance, Environment, ExecOrder, ExecutionStatus, SymbolRules } from "./api";

export type StreamState = "connecting" | "live" | "polling" | "idle" | "offline";

export interface ExecState {
  /** "signed-out": the API answered 401; "error": the status request failed otherwise. */
  phase: "loading" | "signed-out" | "error" | "ready";
  error: string | null;
  status: ExecutionStatus | null;
  /** Non-zero balances of the current mode's account; null until loaded. */
  balances: Balance[] | null;
  /** Open orders on every symbol; null until loaded. */
  orders: ExecOrder[] | null;
  accountError: string | null;
  stream: { state: StreamState; message?: string };
  rules: Record<string, SymbolRules>;
  /** Why the last rules fetch for a symbol failed; cleared when it succeeds. Not shown in the UI. */
  rulesError: Record<string, string>;
  /** Client order ids with a request in flight (their lines and rows show as busy). */
  busy: Record<string, true>;
  /** Bumped when an order closes, so history views refetch. */
  historyVersion: number;
}

export interface ConfirmRequest {
  title: string;
  rows: [label: string, value: string][];
  confirmLabel: string;
  /** Live (mainnet) action: shown with the LIVE warning. */
  live: boolean;
  tone: "buy" | "sell" | "danger" | "neutral";
}

/** UI services the always-mounted mode badge provides to non-React code (the chart plugin). */
export interface ExecHost {
  confirm(req: ConfirmRequest): Promise<boolean>;
  notify(kind: "fill" | "error" | "alert", title: string, body: string): void;
}

const OPEN = new Set(["NEW", "PARTIALLY_FILLED", "PENDING_NEW"]);
export const isOpen = (o: ExecOrder) => OPEN.has(o.status);

let state: ExecState = {
  phase: "loading",
  error: null,
  status: null,
  balances: null,
  orders: null,
  accountError: null,
  stream: { state: "idle" },
  rules: {},
  rulesError: {},
  busy: {},
  historyVersion: 0,
};
const listeners = new Set<() => void>();
let host: ExecHost | null = null;

function set(patch: Partial<ExecState>) {
  state = { ...state, ...patch };
  listeners.forEach((fn) => fn());
}

export const getExecState = () => state;

export function setExecHost(next: ExecHost | null) {
  host = next;
}

export const confirmAction = (req: ConfirmRequest) => (host ? host.confirm(req) : Promise.resolve(window.confirm(`${req.title}?`)));
export const notifyExec = (kind: "fill" | "error" | "alert", title: string, body: string) => host?.notify(kind, title, body);

export const errorText = (err: unknown) =>
  err instanceof ApiError ? err.message : err instanceof TypeError ? "Can't reach the server. Check your connection." : "Something went wrong";

export const currentMode = (s: ExecState = state): Environment => s.status?.mode ?? "testnet";
export const hasKeyFor = (s: ExecState, env: Environment) => !!s.status?.keys.some((k) => k.environment === env);
export const isConnected = (s: ExecState = state) => s.phase === "ready" && hasKeyFor(s, currentMode(s));

// --- Loading -------------------------------------------------------------------------
/** The app's session, fed by the always-mounted badge; the status API is only asked once signed in. */
let session: AuthStatus = "loading";
let statusRequest: Promise<void> | null = null;

export function setExecSession(next: AuthStatus) {
  if (next === session) return;
  session = next;
  if (stopWatching) void refreshStatus();
}

function markSignedOut() {
  closeSocket();
  set({ phase: "signed-out", error: null, status: null, balances: null, orders: null });
}

/** Re-reads the execution status; concurrent calls share one request. */
export function refreshStatus(): Promise<void> {
  if (session === "loading") return Promise.resolve();
  if (session === "anonymous") {
    markSignedOut();
    return Promise.resolve();
  }
  statusRequest ??= loadStatus().finally(() => {
    statusRequest = null;
  });
  return statusRequest;
}

async function loadStatus() {
  try {
    const status = await api.fetchStatus();
    if (session !== "authenticated") return markSignedOut();
    set({ phase: "ready", status, error: null });
    if (isConnected()) {
      openSocket();
      void refreshAccount();
    } else {
      closeSocket();
      set({ balances: null, orders: null, accountError: null });
    }
  } catch (err) {
    if (session !== "authenticated" || (err instanceof ApiError && err.status === 401)) return markSignedOut();
    closeSocket();
    set({ phase: "error", error: errorText(err), status: null, balances: null, orders: null });
  }
}

export async function refreshAccount() {
  if (!isConnected()) return;
  try {
    const [account, orders] = await Promise.all([api.fetchAccount(), api.fetchOpenOrders()]);
    set({ balances: account.balances, orders, accountError: null });
  } catch (err) {
    set({ accountError: errorText(err) });
  }
}

export async function loadRules(symbol: string): Promise<SymbolRules | null> {
  if (state.rules[symbol]) return state.rules[symbol];
  if (!isConnected() || !isBinanceSpot(symbol)) return null;
  try {
    const rules = await api.fetchRules(symbol);
    const { [symbol]: _cleared, ...rulesError } = state.rulesError;
    set({ rules: { ...state.rules, [symbol]: rules }, rulesError });
    return rules;
  } catch (err) {
    set({ rulesError: { ...state.rulesError, [symbol]: errorText(err) } });
    return null;
  }
}

// --- Order bookkeeping ---------------------------------------------------------------
/** Orders seen closed; a late "open" update for one (REST response after a WS fill) is stale. */
const closedIds = new Set<string>();

function applyOrder(order: ExecOrder) {
  if (isOpen(order) && closedIds.has(order.clientOrderId)) return;
  if (!isOpen(order)) closedIds.add(order.clientOrderId);
  const rest = (state.orders ?? []).filter((o) => o.clientOrderId !== order.clientOrderId);
  const orders = isOpen(order) ? [order, ...rest].sort((a, b) => b.time - a.time) : rest;
  set({ orders, historyVersion: isOpen(order) ? state.historyVersion : state.historyVersion + 1 });
}

function mergeBalances(changed: Balance[]) {
  const map = new Map((state.balances ?? []).map((b) => [b.asset, b]));
  for (const b of changed) map.set(b.asset, b);
  set({ balances: [...map.values()].filter((b) => Number(b.free) > 0 || Number(b.locked) > 0) });
}

async function withBusy<T>(id: string, fn: () => Promise<T>): Promise<T> {
  set({ busy: { ...state.busy, [id]: true } });
  try {
    return await fn();
  } finally {
    const { [id]: _done, ...busy } = state.busy;
    set({ busy });
  }
}

// --- Actions (all throw ApiError for the caller to show) -----------------------------
export async function connect(body: Parameters<typeof api.connectKey>[0]) {
  await api.connectKey(body);
  await refreshStatus();
}

export async function disconnect(id: string) {
  await api.deleteKey(id);
  set({ rules: {}, rulesError: {} });
  await refreshStatus();
}

export async function switchMode(mode: Environment, confirm?: string) {
  await api.putMode(mode, confirm);
  set({ rules: {}, rulesError: {}, balances: null, orders: null });
  await refreshStatus();
}

export async function submitOrder(order: Omit<api.PlaceOrder, "clientOrderId" | "confirmLive">) {
  // Indian market data (Dhan) is licensed for charts only: never routed to an exchange from here.
  if (isChartsOnly(order.symbol)) throw new Error(CHARTS_ONLY_NOTE);
  const clientOrderId = api.newClientOrderId();
  const res = await withBusy(clientOrderId, () => api.placeOrder({ ...order, clientOrderId, confirmLive: currentMode() === "live" }));
  applyOrder(res.order);
  return res.order;
}

export async function moveOrder(order: ExecOrder, change: { price?: string; stopPrice?: string }) {
  const res = await withBusy(order.clientOrderId, () =>
    api.replaceOrder({
      symbol: order.symbol,
      clientOrderId: order.clientOrderId,
      newClientOrderId: api.newClientOrderId(),
      confirmLive: currentMode() === "live",
      ...change,
    }),
  );
  applyOrder({ ...order, status: "CANCELED" });
  applyOrder(res.order);
  return res.order;
}

export async function cancel(order: ExecOrder) {
  const res = await withBusy(order.clientOrderId, () => api.cancelOrder(order.symbol, order.clientOrderId));
  applyOrder(res.order);
}

export async function cancelAll() {
  const res = await api.cancelAllOrders();
  res.cancelled.forEach(applyOrder);
  await refreshAccount();
  return res;
}

// --- Live updates over our WebSocket ("execution" channel) ---------------------------
type StreamMessage =
  | { type: "execution"; event: "status"; stream: "live" | "polling" | "idle"; message?: string }
  | { type: "execution"; event: "order"; order: ExecOrder; fill?: { qty: string; price: string } }
  | { type: "execution"; event: "balances"; balances: Balance[] }
  | { type: "execution"; event: "snapshot"; orders: ExecOrder[]; balances: Balance[] };

let socket: WebSocket | null = null;
let retryMs = 1000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function onStreamMessage(msg: StreamMessage) {
  switch (msg.event) {
    case "status":
      set({ stream: { state: msg.stream, message: msg.message } });
      break;
    case "order": {
      const { order, fill } = msg;
      applyOrder(order);
      if (fill) {
        const done = order.status === "FILLED";
        notifyExec("fill", `${done ? "Filled" : "Partial fill"}: ${order.side === "BUY" ? "Buy" : "Sell"} ${order.symbol}`, `${fill.qty} @ ${fill.price}`);
      } else if (order.status === "REJECTED" || order.status === "EXPIRED") {
        notifyExec("error", `Order ${order.status.toLowerCase()}`, `${order.side} ${order.origQty} ${order.symbol}`);
      }
      break;
    }
    case "balances":
      mergeBalances(msg.balances);
      break;
    case "snapshot":
      set({ orders: msg.orders, balances: msg.balances });
      break;
  }
}

function openSocket() {
  if (socket || typeof window === "undefined") return;
  set({ stream: { state: "connecting" } });
  const ws = new WebSocket(WS_URL);
  socket = ws;
  ws.onopen = () => {
    retryMs = 1000;
    ws.send(JSON.stringify({ op: "sub", channel: "execution" }));
  };
  ws.onmessage = (ev) => {
    try {
      const msg = JSON.parse(ev.data) as StreamMessage;
      if (msg.type === "execution") onStreamMessage(msg);
    } catch {
      // ignore malformed frames
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    set({ stream: { state: "offline", message: "Reconnecting to the server" } });
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (isConnected()) {
        openSocket();
        void refreshAccount(); // catch up on anything missed while disconnected
      }
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 15_000);
  };
}

function closeSocket() {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  const ws = socket;
  socket = null;
  ws?.close();
  if (state.stream.state !== "idle") set({ stream: { state: "idle" } });
}

// --- Lifecycle: active while any component or plugin subscribes ----------------------
let stopWatching: (() => void) | null = null;

function start() {
  void refreshStatus();
  // Signing in or out (setExecSession) and returning to the tab re-check the status.
  const onVisible = () => {
    if (document.visibilityState === "visible") void refreshStatus();
  };
  document.addEventListener("visibilitychange", onVisible);
  stopWatching = () => {
    document.removeEventListener("visibilitychange", onVisible);
    closeSocket();
  };
}

export function subscribeExec(fn: () => void): () => void {
  listeners.add(fn);
  if (listeners.size === 1 && !stopWatching) start();
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0 && stopWatching) {
      stopWatching();
      stopWatching = null;
    }
  };
}

export function useExec(): ExecState {
  return useSyncExternalStore(subscribeExec, getExecState, getExecState);
}
