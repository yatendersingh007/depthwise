"use client";

import { useCallback, useState } from "react";
import { uid } from "@/lib/drawings";

const TOAST_MS = 12_000;

export interface ToastAction {
  label: string;
  run(): void;
}

export interface Toast {
  id: string;
  kind: "alert" | "fill" | "error";
  title: string;
  body: string;
  /** One button next to the text (e.g. Undo); the toast closes when it is used. */
  action?: ToastAction;
  /** A toast with the same key replaces the earlier one instead of stacking. */
  key?: string;
  /** How long the toast stays up (default 12 s). */
  ms?: number;
}

export type Notify = (t: Omit<Toast, "id">) => void;

/** Adds a toast to the stack: same-key toasts are replaced, and at most five stay on screen. */
export function pushToast(list: readonly Toast[], t: Toast, max = 5): Toast[] {
  const kept = t.key ? list.filter((x) => x.key !== t.key) : list;
  return [...kept.slice(-(max - 1)), t];
}

/** On-screen notifications that dismiss themselves after a few seconds. */
export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push: Notify = useCallback(
    (t) => {
      const id = uid();
      setToasts((list) => pushToast(list, { ...t, id }));
      setTimeout(() => dismiss(id), t.ms ?? TOAST_MS);
    },
    [dismiss],
  );
  return { toasts, push, dismiss };
}
