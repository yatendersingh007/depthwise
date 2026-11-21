"use client";

import { useAuth } from "@/hooks/useAuth";
import { AccountIcon } from "../icons";
import { RegisteredSections, SignInPrompt } from "./parts";
import styles from "../account.module.css";

/** Exchange connections are provided by the execution feature through registerSettingsSection({ tab: "exchanges" }). */
export default function ExchangesTab() {
  const auth = useAuth();
  if (auth.status === "loading") return <div className={`skeleton ${styles.cardSkeleton}`} aria-busy="true" />;
  if (!auth.user) return <SignInPrompt what="connect exchange accounts" />;
  return (
    <div className={styles.setStack}>
      <RegisteredSections
        tab="exchanges"
        empty={
          <div className={`empty-state ${styles.signInPrompt}`}>
            <span className={styles.promptIcon}>
              <AccountIcon name="plug" size={22} />
            </span>
            <p>No exchange connections yet. Live order routing will appear here once it&apos;s available. Paper trading works without one.</p>
          </div>
        }
      />
    </div>
  );
}
