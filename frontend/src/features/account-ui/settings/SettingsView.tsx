"use client";

import { useState } from "react";
import { TabPanels, TabStrip, type TabItem } from "@/components/shell/Tabs";
import type { SettingsTabId } from "@/lib/account";
import type { OverlayProps } from "@/lib/registry";
import AiKeyTab from "./AiKeyTab";
import ExchangesTab from "./ExchangesTab";
import NotificationsTab from "./NotificationsTab";
import PreferencesTab from "./PreferencesTab";
import ProfileTab from "./ProfileTab";
import SecurityTab from "./SecurityTab";
import styles from "../account.module.css";

const TAB_IDS: readonly SettingsTabId[] = ["profile", "preferences", "notifications", "exchanges", "ai", "security"];
const isTab = (v: unknown): v is SettingsTabId => typeof v === "string" && (TAB_IDS as readonly string[]).includes(v);

/** Settings sheet. Open a tab directly with `openOverlay(ACCOUNT_OVERLAY.settings, { tab })`. */
export default function SettingsView({ data, close }: OverlayProps) {
  const requested = (data as { tab?: unknown } | null)?.tab;
  const [tab, setTab] = useState<SettingsTabId>(isTab(requested) ? requested : "profile");

  const items: TabItem[] = [
    { id: "profile", title: "Profile", render: () => <ProfileTab /> },
    { id: "preferences", title: "Preferences", render: () => <PreferencesTab /> },
    { id: "notifications", title: "Notifications", render: () => <NotificationsTab /> },
    { id: "exchanges", title: "Exchanges", render: () => <ExchangesTab /> },
    { id: "ai", title: "AI", render: () => <AiKeyTab /> },
    { id: "security", title: "Security", render: () => <SecurityTab close={close} /> },
  ];

  return (
    <div className={styles.settings}>
      <div className={styles.settingsTabs}>
        <TabStrip scope="settings" label="Settings sections" items={items} selected={tab} onSelect={(id) => isTab(id) && setTab(id)} overflowMenu />
      </div>
      <TabPanels scope="settings" items={items} selected={tab} className={styles.settingsPanel} />
    </div>
  );
}
