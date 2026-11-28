"use client";

import { CHARTS_ONLY_NOTE, isChartsOnly } from "@/lib/markets";
import { useSyncExternalStore } from "react";
import { ApiError } from "@/lib/api";
import * as api from "./api";
import { refreshPlanPaused } from "./planNotice";
import { markSignedOut } from "./session";
import type { AlertEvent, AlertInput, AlertsResponse, BulkAction, ChannelsInfo, ServerAlert } from "./types";

/**
 * Client cache of the signed-in user's server alerts, history and channel settings.
 * Shared by the alert manager, the editor overlay and useAlerts (chart lines, bell tool).
 */

export type Phase = "idle" | "loading" | "ready" | "error";

export interface AlertsState extends Partial<Omit<AlertsResponse, "alerts">> {
  phase: Phase;
  alerts: ServerAlert[];
  error: string | null;
}

export interface EventsState {
  phase: Phase;
  events: AlertEvent[];
  hasMore: boolean;
  error: string | null;
}

export interface ChannelsState {
  phase: Phase;
  info: ChannelsInfo | null;
  error: string | null;
}

function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T | ((prev: T) => T)) {
      value = typeof next === "function" ? (next as (prev: T) => T)(value) : next;
      listeners.forEach((fn) => fn());
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    initial,
  };
}

const alertsStore = createStore<AlertsState>({ phase: "idle", alerts: [], error: null });
const eventsStore = createStore<EventsState>({ phase: "idle", events: [], hasMore: false, error: null });
const channelsStore = createStore<ChannelsState>({ phase: "idle", info: null, error: null });

const use = <T>(s: ReturnType<typeof createStore<T>>) => useSyncExternalStore(s.subscribe, s.get, () => s.initial);
export const useServerAlerts = () => use(alertsStore);
export const useAlertEvents = () => use(eventsStore);
export const useAlertChannels = () => use(channelsStore);

/** A message fit for the UI; a 401 also flips the session to signed out. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 401) markSignedOut();
    return err.message;
  }
  if (err instanceof TypeError) return "Can't reach the server. Check your connection and try again.";
  return err instanceof Error ? err.message : "Something went wrong";
}

/** Clears everything (on sign-out). */
export function resetServerAlerts() {
  alertsStore.set(alertsStore.initial);
  eventsStore.set(eventsStore.initial);
  channelsStore.set(channelsStore.initial);
  lastEventId = null;
}

// ---- Alerts ----

export async function loadAlerts() {
  alertsStore.set((s) => ({ ...s, phase: s.phase === "ready" ? "ready" : "loading", error: null }));
  try {
    const r = await api.fetchAlerts();
    alertsStore.set({ phase: "ready", alerts: r.alerts, usage: r.usage, available: r.available, pausedIds: r.pausedIds, planPaused: r.planPaused ?? null, error: null });
  } catch (err) {
    alertsStore.set((s) => ({ ...s, phase: "error", error: errorMessage(err) }));
  }
}

const activeCount = (alerts: ServerAlert[]) => alerts.filter((a) => a.active).length;

function putAlert(alert: ServerAlert) {
  alertsStore.set((s) => {
    const exists = s.alerts.some((a) => a.id === alert.id);
    const alerts = exists ? s.alerts.map((a) => (a.id === alert.id ? alert : a)) : [alert, ...s.alerts];
    return { ...s, alerts, usage: s.usage && { ...s.usage, active: activeCount(alerts) }, planPaused: refreshPlanPaused(s.planPaused, alerts) };
  });
}

/** These throw ApiError/TypeError for the caller to show; the cache is updated on success. */
export async function createServerAlert(input: AlertInput) {
  // The server refuses Indian (charts-only) markets too; say so without a round trip.
  if (isChartsOnly(input.symbol)) throw new Error(CHARTS_ONLY_NOTE);
  const alert = await api.createAlert(input);
  putAlert(alert);
  return alert;
}

export async function updateServerAlert(id: string, input: AlertInput) {
  const alert = await api.updateAlert(id, input);
  putAlert(alert);
  return alert;
}

export async function toggleServerAlert(id: string, active: boolean) {
  putAlert(await api.setAlertActive(id, active));
}

/** Moves an alert's expiry; `activate` also switches it back on (an expired alert being extended). */
export async function setServerAlertExpiry(id: string, expiresAt: number | null, activate = false) {
  putAlert(await api.patchAlert(id, activate ? { expiresAt, active: true } : { expiresAt }));
}

/** Runs a bulk action on the server and takes its fresh list. Resolves to the server's report. */
export async function bulkServerAlerts(action: BulkAction, ids?: string[]) {
  const r = await api.bulkAlerts(action, ids);
  alertsStore.set((s) => ({ ...s, phase: "ready", alerts: r.alerts, usage: r.usage, planPaused: r.planPaused ?? null, error: null }));
  return r;
}

/** The cached alerts, outside React (e.g. to look up a firing's toast / sound switches). */
export const getServerAlerts = () => alertsStore.get().alerts;

export async function removeServerAlert(id: string) {
  const before = alertsStore.get();
  alertsStore.set((s) => {
    const alerts = s.alerts.filter((a) => a.id !== id);
    return { ...s, alerts, usage: s.usage && { ...s.usage, active: activeCount(alerts) }, planPaused: refreshPlanPaused(s.planPaused, alerts) };
  });
  try {
    await api.deleteAlert(id);
  } catch (err) {
    alertsStore.set(before);
    throw err;
  }
}

// ---- History ----

const PAGE = 30;

export async function loadEvents() {
  eventsStore.set((s) => ({ ...s, phase: s.phase === "ready" ? "ready" : "loading", error: null }));
  try {
    const events = await api.fetchEvents(PAGE);
    eventsStore.set({ phase: "ready", events, hasMore: events.length === PAGE, error: null });
    if (events[0]) lastEventId = Math.max(lastEventId ?? 0, events[0].id);
  } catch (err) {
    eventsStore.set((s) => ({ ...s, phase: "error", error: errorMessage(err) }));
  }
}

export async function loadMoreEvents() {
  const { events } = eventsStore.get();
  const oldest = events.at(-1)?.id;
  if (!oldest) return;
  try {
    const more = await api.fetchEvents(PAGE, oldest);
    eventsStore.set((s) => ({ ...s, events: [...s.events, ...more], hasMore: more.length === PAGE, error: null }));
  } catch (err) {
    eventsStore.set((s) => ({ ...s, error: errorMessage(err) }));
  }
}

export async function clearHistory() {
  await api.clearEvents();
  eventsStore.set({ phase: "ready", events: [], hasMore: false, error: null });
}

// ---- Channels ----

export async function loadChannels() {
  channelsStore.set((s) => ({ ...s, phase: s.phase === "ready" ? "ready" : "loading", error: null }));
  try {
    channelsStore.set({ phase: "ready", info: await api.fetchChannels(), error: null });
  } catch (err) {
    channelsStore.set((s) => ({ ...s, phase: "error", error: errorMessage(err) }));
  }
}

export async function patchChannels(patch: api.ChannelsPatch) {
  const info = await api.saveChannels(patch);
  channelsStore.set({ phase: "ready", info, error: null });
  return info;
}

/** After this device subscribes or unsubscribes from push. */
export const bumpPushDevices = (delta: number) =>
  channelsStore.set((s) => (s.info ? { ...s, info: { ...s.info, pushDevices: Math.max(0, s.info.pushDevices + delta) } } : s));

// ---- Live feed: new firings while the page is open ----

const POLL_MS = 20_000;
let lastEventId: number | null = null;

/**
 * Polls for new firings (and immediately when the service worker relays a push) and calls
 * `onEvent` for each, oldest first. Firings from before the feed started are not replayed.
 * Returns a stop function.
 */
export function startEventFeed(onEvent: (e: AlertEvent) => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;

  const poll = async () => {
    if (stopped || running) return;
    running = true;
    try {
      if (lastEventId == null) {
        lastEventId = (await api.fetchEvents(1))[0]?.id ?? 0;
      } else {
        const fresh = await api.fetchEventsSince(lastEventId);
        if (fresh.length > 0 && !stopped) {
          lastEventId = fresh[fresh.length - 1].id;
          eventsStore.set((s) => (s.phase === "ready" ? { ...s, events: [...[...fresh].reverse(), ...s.events] } : s));
          fresh.forEach(onEvent);
          void loadAlerts(); // trigger counts, "once" alerts switched off
        }
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) markSignedOut();
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(poll, POLL_MS);
    }
  };

  const pollNow = () => {
    clearTimeout(timer);
    void poll();
  };
  const onVisible = () => document.visibilityState === "visible" && pollNow();
  const onSwMessage = (e: MessageEvent) => {
    if ((e.data as { type?: string } | null)?.type === "alert-fired") pollNow();
  };

  void poll();
  document.addEventListener("visibilitychange", onVisible);
  navigator.serviceWorker?.addEventListener("message", onSwMessage);
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisible);
    navigator.serviceWorker?.removeEventListener("message", onSwMessage);
  };
}
