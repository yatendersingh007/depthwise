"use client";

import { useSyncExternalStore } from "react";
import { loadJson, saveJson } from "@/lib/storage";

/**
 * Count of alert firings the user has not looked at yet: raised by every firing (server feed
 * and this device's alerts), cleared when the History view is on screen. Kept in this browser
 * so a reload doesn't lose it.
 */

const KEY = "tradeview:alerts.unseen";
const MAX = 999;

let count: number | null = null;
const listeners = new Set<() => void>();

function current(): number {
  if (count == null) {
    const saved = loadJson<number>(KEY, 0);
    count = Number.isInteger(saved) && saved > 0 ? Math.min(saved, MAX) : 0;
  }
  return count;
}

function set(next: number) {
  if (next === current()) return;
  count = next;
  saveJson(KEY, next);
  listeners.forEach((fn) => fn());
}

export const getUnseen = () => current();

/** Adds `n` new firings. */
export function noteFirings(n = 1) {
  if (n > 0) set(Math.min(MAX, current() + n));
}

/** The user has seen the history. */
export function clearUnseen() {
  set(0);
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export const useUnseen = () => useSyncExternalStore(subscribe, current, () => 0);

/** Short text for a count badge ("999+" past the cap). */
export const unseenLabel = (n: number) => (n >= MAX ? `${MAX}+` : String(n));

/** For tests: forget the cached value so the next read comes from storage. */
export function _resetUnseenCache() {
  count = null;
}
