import type { PlanId } from "@/lib/auth";
import { AccountIcon } from "./icons";
import styles from "./account.module.css";

export default function PlanBadge({ plan, name }: { plan: PlanId; name?: string }) {
  const label = name ?? (plan === "pro" ? "Pro" : "Free");
  if (plan === "free") return <span className={`badge ${styles.planBadge}`}>{label}</span>;
  return (
    <span className={`badge badge-accent ${styles.planBadge}`}>
      <AccountIcon name="sparkle" size={11} />
      {label}
    </span>
  );
}
