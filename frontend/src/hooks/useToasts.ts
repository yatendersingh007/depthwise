"use client";

import { useCallback, useState } from "react";
import { uid } from "@/lib/drawings";

const TOAST_MS = 12_000;

export interface Toast {
  id: string;
  kind: "alert" | "fill" | "error";
  title: string;
  body: string;
}

export type Notify = (t: Omit<Toast, "id">) => void;

/** On-screen notifications that dismiss themselves after a few seconds. */
export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push: Notify = useCallback(
    (t) => {
      const id = uid();
      setToasts((list) => [...list.slice(-4), { ...t, id }]);
      setTimeout(() => dismiss(id), TOAST_MS);
    },
    [dismiss],
  );
  return { toasts, push, dismiss };
}
