"use client";

import { Icon } from "@/components/shell/Icon";
import { useWorkspace } from "@/lib/workspace";
import type { ThemeName } from "@/lib/theme";
import { RegisteredSections, SettingsCard } from "./parts";
import styles from "../account.module.css";

const THEMES: { id: ThemeName; label: string; icon: "moon" | "sun" }[] = [
  { id: "dark", label: "Dark", icon: "moon" },
  { id: "light", label: "Light", icon: "sun" },
];

export default function PreferencesTab() {
  const ws = useWorkspace();
  return (
    <div className={styles.setStack}>
      <SettingsCard title="Appearance" description="Applies to the app and every chart on this device." icon="palette">
        <div className={`seg ${styles.themeSeg}`} role="group" aria-label="Theme">
          {THEMES.map((t) => (
            <button key={t.id} className={ws.theme === t.id ? "on" : undefined} aria-pressed={ws.theme === t.id} onClick={() => ws.setTheme(t.id)}>
              <Icon name={t.icon} size={15} />
              {t.label}
            </button>
          ))}
        </div>
      </SettingsCard>
      <RegisteredSections tab="preferences" />
    </div>
  );
}
