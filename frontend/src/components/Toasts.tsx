"use client";

import type { Toast } from "@/hooks/useToasts";

const ICONS: Record<Toast["kind"], string> = { alert: "🔔", fill: "✓", error: "!" };

export default function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <span className="toast-icon" aria-hidden>
            {ICONS[t.kind]}
          </span>
          <div className="toast-text">
            <b>{t.title}</b>
            <span>{t.body}</span>
          </div>
          <button className="toast-close" aria-label="Dismiss" onClick={() => onDismiss(t.id)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}
