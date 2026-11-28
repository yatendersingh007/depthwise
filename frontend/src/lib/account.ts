"use client";

import { useEffect, useSyncExternalStore, type ComponentType } from "react";
import type { PlanLimits } from "./auth";
import { onRemoteStateApplied } from "./cloudSync";
import { isObject, loadJson, saveJson } from "./storage";

/**
 * Public API of the account feature for other features: overlay ids, plan feature labels,
 * Settings sections, and notification preferences. Gating helpers are in hooks/useEntitlement.
 */

/** Open with `useWorkspace().openOverlay(id, data)`. */
export const ACCOUNT_OVERLAY = {
  /** data: `{ mode?: "signin" | "register" }` */
  signIn: "account:sign-in",
  /** data: `{ tab?: SettingsTabId }` */
  settings: "account:settings",
  /** data: `{ feature?: keyof PlanLimits }` highlights what the user wanted to unlock. */
  plans: "account:plans",
} as const;

export type SettingsTabId = "profile" | "preferences" | "notifications" | "exchanges" | "ai" | "security";

/** Short names of plan entitlements, for lock badges and the pricing table. */
export const FEATURE_LABELS: Record<keyof PlanLimits, string> = {
  charts: "Multi-chart layouts",
  indicatorsPerChart: "Indicators per chart",
  serverAlerts: "Server-side alerts",
  webhooks: "Webhook alerts",
  aiCreditsPerMonth: "AI assistant",
  orderFlowHistoryDays: "Order-flow history",
  portfolioBacktests: "Portfolio backtests",
  stateKeys: "Synced items",
  stateBytes: "Cloud storage",
};

/** Whether a plan limit covers `amount`: booleans gate on/off, numbers are capacities, null is unlimited. */
export function grants(limit: PlanLimits[keyof PlanLimits], amount = 1): boolean {
  if (limit === null) return true;
  if (typeof limit === "boolean") return limit;
  return limit >= amount;
}

// --- Settings sections ---------------------------------------------------------------

/**
 * A block another feature adds to a Settings tab, e.g. the execution feature's exchange
 * connections (`tab: "exchanges"`) or push/email channels (`tab: "notifications"`).
 * The component renders inside a glass card under `title`; keep it compact and keyboard reachable.
 */
export interface SettingsSection {
  id: string;
  order?: number;
  tab: Extract<SettingsTabId, "notifications" | "exchanges" | "preferences">;
  title: string;
  description?: string;
  component: ComponentType;
}

let sections: readonly SettingsSection[] = [];
const sectionListeners = new Set<() => void>();
const subscribeSections = (fn: () => void) => {
  sectionListeners.add(fn);
  return () => void sectionListeners.delete(fn);
};
const getSections = () => sections;

/** Adds a section to the Settings view. Returns an unregister function. */
export function registerSettingsSection(section: SettingsSection): () => void {
  sections = [...sections.filter((s) => s.id !== section.id), section].sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  sectionListeners.forEach((fn) => fn());
  return () => {
    sections = sections.filter((s) => s !== section);
    sectionListeners.forEach((fn) => fn());
  };
}

export function useSettingsSections(tab: SettingsSection["tab"]): SettingsSection[] {
  const all = useSyncExternalStore(subscribeSections, getSections, getSections);
  return all.filter((s) => s.tab === tab);
}

// --- Notification preferences ----------------------------------------------------------

export interface NotificationPrefs {
  /** Chimes for alert hits and paper fills. */
  sound: boolean;
  /** Mute sounds (and, for features that honor it, pushes/emails) between start and end, local time. */
  quietHours: { enabled: boolean; start: string; end: string };
}

export const NOTIFICATION_PREFS_KEY = "tradeview:notification-prefs";
const DEFAULT_PREFS: NotificationPrefs = { sound: true, quietHours: { enabled: false, start: "22:00", end: "07:00" } };

let prefs: NotificationPrefs | null = null;
const prefListeners = new Set<() => void>();

const HHMM = /^\d{2}:\d{2}$/;

/** Pure: turns any stored value into valid preferences (a field of the wrong type falls back to its default). */
export function parseNotificationPrefs(raw: unknown): NotificationPrefs {
  const stored = isObject(raw) ? raw : {};
  const q = isObject(stored.quietHours) ? stored.quietHours : {};
  const d = DEFAULT_PREFS.quietHours;
  return {
    sound: typeof stored.sound === "boolean" ? stored.sound : DEFAULT_PREFS.sound,
    quietHours: {
      enabled: typeof q.enabled === "boolean" ? q.enabled : d.enabled,
      start: typeof q.start === "string" && HHMM.test(q.start) ? q.start : d.start,
      end: typeof q.end === "string" && HHMM.test(q.end) ? q.end : d.end,
    },
  };
}

function readPrefs(): NotificationPrefs {
  return parseNotificationPrefs(loadJson<unknown>(NOTIFICATION_PREFS_KEY, null));
}

/** Current preferences (read lazily from storage; safe to call outside React). */
export function getNotificationPrefs(): NotificationPrefs {
  if (typeof window === "undefined") return DEFAULT_PREFS;
  return (prefs ??= readPrefs());
}

export function setNotificationPrefs(update: (p: NotificationPrefs) => NotificationPrefs) {
  prefs = update(getNotificationPrefs());
  saveJson(NOTIFICATION_PREFS_KEY, prefs);
  prefListeners.forEach((fn) => fn());
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

/** True inside the quiet-hours window (which may wrap past midnight). */
export function inQuietHours(p: NotificationPrefs = getNotificationPrefs(), now = new Date()): boolean {
  if (!p.quietHours.enabled) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  const start = minutes(p.quietHours.start);
  const end = minutes(p.quietHours.end);
  if (start === end) return false;
  return start < end ? t >= start && t < end : t >= start || t < end;
}

/** Whether a notification sound may play right now. */
export const soundAllowed = () => getNotificationPrefs().sound && !inQuietHours();

const subscribePrefs = (fn: () => void) => {
  prefListeners.add(fn);
  return () => void prefListeners.delete(fn);
};

/** Live preferences; also picks up values pulled from the cloud. */
export function useNotificationPrefs(): NotificationPrefs {
  useEffect(
    () =>
      onRemoteStateApplied((keys) => {
        if (!keys.includes(NOTIFICATION_PREFS_KEY)) return;
        prefs = readPrefs();
        prefListeners.forEach((fn) => fn());
      }),
    [],
  );
  return useSyncExternalStore(subscribePrefs, getNotificationPrefs, () => DEFAULT_PREFS);
}
