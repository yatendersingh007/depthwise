"use client";

import { useEffect, useState } from "react";
import { inQuietHours, setNotificationPrefs, useNotificationPrefs } from "@/lib/account";
import { RegisteredSections, SettingsCard, SwitchRow } from "./parts";
import styles from "../account.module.css";

type Permission = NotificationPermission | "unsupported";

export default function NotificationsTab() {
  const prefs = useNotificationPrefs();
  const [permission, setPermission] = useState<Permission | null>(null);

  useEffect(() => {
    setPermission(typeof Notification === "undefined" ? "unsupported" : Notification.permission);
  }, []);

  const quiet = prefs.quietHours;
  const setQuiet = (patch: Partial<typeof quiet>) => setNotificationPrefs((p) => ({ ...p, quietHours: { ...p.quietHours, ...patch } }));
  const quietNow = inQuietHours(prefs);

  const askPermission = async () => {
    try {
      setPermission(await Notification.requestPermission());
    } catch {
      setPermission("denied");
    }
  };

  return (
    <div className={styles.setStack}>
      <SettingsCard title="Sounds" description="Short chimes when an alert triggers or a paper order fills." icon="bell">
        <SwitchRow label="Play sounds" checked={prefs.sound} onChange={(on) => setNotificationPrefs((p) => ({ ...p, sound: on }))} />
        <SwitchRow
          label="Quiet hours"
          description={quietNow ? "Quiet hours are on right now." : "Mute sounds overnight. Alerts still show on screen."}
          checked={quiet.enabled}
          onChange={(on) => setQuiet({ enabled: on })}
        />
        {quiet.enabled && (
          <div className={styles.timeRow}>
            <label className={styles.stackField}>
              <span>From</span>
              <input className="input num" type="time" value={quiet.start} required onChange={(e) => e.target.value && setQuiet({ start: e.target.value })} />
            </label>
            <label className={styles.stackField}>
              <span>Until</span>
              <input className="input num" type="time" value={quiet.end} required onChange={(e) => e.target.value && setQuiet({ end: e.target.value })} />
            </label>
          </div>
        )}
      </SettingsCard>

      <SettingsCard title="Browser notifications" description="System notifications for price alerts while this tab is in the background." icon="bell">
        <div className={styles.formFoot} aria-live="polite">
          {permission === null && <span className="skeleton skeleton-text" style={{ width: 140 }} />}
          {permission === "granted" && <span className="badge badge-up">Allowed</span>}
          {permission === "denied" && <span className={styles.muted}>Blocked. Allow notifications for this site in your browser settings.</span>}
          {permission === "unsupported" && <span className={styles.muted}>This browser doesn&apos;t support notifications.</span>}
          {permission === "default" && (
            <>
              <span className={styles.muted}>Not enabled yet.</span>
              <button className="btn small" onClick={askPermission}>
                Allow notifications
              </button>
            </>
          )}
        </div>
      </SettingsCard>

      <RegisteredSections
        tab="notifications"
        empty={<p className={styles.muted}>Push and email delivery for alerts will appear here when this server offers them.</p>}
      />
    </div>
  );
}
