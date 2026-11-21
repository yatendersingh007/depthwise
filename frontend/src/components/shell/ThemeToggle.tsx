"use client";

import { setTheme, useTheme } from "@/lib/theme";
import { Icon } from "./Icon";

export default function ThemeToggle({ className = "icon-btn" }: { className?: string }) {
  const theme = useTheme();
  const next = theme === "dark" ? "light" : "dark";
  return (
    <button className={`${className} theme-toggle`} onClick={() => setTheme(next)} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      <span className="theme-icon" data-theme-icon={theme}>
        <Icon name={theme === "dark" ? "moon" : "sun"} />
      </span>
    </button>
  );
}
