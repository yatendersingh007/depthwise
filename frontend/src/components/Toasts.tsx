"use client";

import type { Toast } from "@/hooks/useToasts";
import { Icon, type IconName } from "./shell/Icon";

const ICONS: Record<Toast["kind"], IconName> = { alert: "bell", fill: "wallet", error: "close" };

export default function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`}>
          <span className="toast-icon" aria-hidden>
            <Icon name={ICONS[t.kind]} size={16} />
          </span>
          <div className="toast-text">
            <b>{t.title}</b>
            <span>{t.body}</span>
          </div>
          {t.action && (
            <button
              className="btn small primary toast-action"
              onClick={() => {
                t.action?.run();
                onDismiss(t.id);
              }}
            >
              {t.action.label}
            </button>
          )}
          <button className="icon-btn ghost small" aria-label="Dismiss" onClick={() => onDismiss(t.id)}>
            <Icon name="close" size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
