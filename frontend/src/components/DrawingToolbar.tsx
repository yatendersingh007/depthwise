"use client";

import { useEffect } from "react";
import type { DrawingTool } from "@/lib/types";

interface Props {
  tool: DrawingTool;
  onTool: (tool: DrawingTool) => void;
  drawingCount: number;
  onClearDrawings: () => void;
}

const TOOLS: { value: DrawingTool; label: string; shortcut: string; code?: string; icon: React.ReactNode }[] = [
  { value: "cursor", label: "Cursor", shortcut: "Esc", icon: <path d="M6 3l12 9-5.5 1.2L15 20l-2.6 1.1-2.6-6.6L6 18z" /> },
  {
    value: "trend",
    label: "Trend line",
    shortcut: "Alt+T",
    code: "KeyT",
    icon: (
      <>
        <path d="M7 17 17 7" />
        <circle cx="5.5" cy="18.5" r="2" />
        <circle cx="18.5" cy="5.5" r="2" />
      </>
    ),
  },
  {
    value: "hline",
    label: "Horizontal line",
    shortcut: "Alt+H",
    code: "KeyH",
    icon: (
      <>
        <path d="M2 12h8M14 12h8" />
        <circle cx="12" cy="12" r="2" />
      </>
    ),
  },
  {
    value: "fib",
    label: "Fib retracement",
    shortcut: "Alt+F",
    code: "KeyF",
    icon: <path d="M3 4h18M3 9h18M3 14h18M3 20h18" />,
  },
  {
    value: "alert",
    label: "Price alert (click a price level)",
    shortcut: "Alt+A",
    code: "KeyA",
    icon: (
      <>
        <path d="M6 16v-5a6 6 0 1 1 12 0v5l2 2H4z" />
        <path d="M10 21a2 2 0 0 0 4 0" />
      </>
    ),
  },
];

export default function DrawingToolbar({ tool, onTool, drawingCount, onClearDrawings }: Props) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") return;
      if (e.key === "Escape") return onTool("cursor");
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      const match = TOOLS.find((t) => t.code === e.code);
      if (match) {
        e.preventDefault();
        onTool(match.value);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onTool]);

  return (
    <nav className="draw-bar" aria-label="Drawing tools">
      {TOOLS.map((t) => (
        <button
          key={t.value}
          className={`draw-btn ${tool === t.value ? "active" : ""}`}
          title={`${t.label} (${t.shortcut})`}
          aria-label={t.label}
          aria-pressed={tool === t.value}
          onClick={() => onTool(tool === t.value ? "cursor" : t.value)}
        >
          <Icon>{t.icon}</Icon>
        </button>
      ))}
      <div className="draw-sep" />
      <button
        className="draw-btn danger"
        title="Remove all drawings on this symbol"
        aria-label="Remove all drawings on this symbol"
        disabled={drawingCount === 0}
        onClick={onClearDrawings}
      >
        <Icon>
          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />
        </Icon>
      </button>
    </nav>
  );
}

function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}
