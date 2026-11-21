import styles from "./screener.module.css";

const W = 72;
const H = 22;
const PAD = 2;

/** Last 24 hourly closes; colored by direction over the window (the cell also shows the % change in text). */
export function Sparkline({ values }: { values: readonly number[] }) {
  if (values.length < 2) return <span className={`skeleton ${styles.sparkSkeleton}`} aria-hidden />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const step = (W - PAD * 2) / (values.length - 1);
  const points = values.map((v, i) => `${(PAD + i * step).toFixed(1)},${(H - PAD - ((v - min) / span) * (H - PAD * 2)).toFixed(1)}`).join(" ");
  const up = values[values.length - 1] >= values[0];
  return (
    <svg className={`${styles.spark} ${up ? styles.sparkUp : styles.sparkDown}`} width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden>
      <polyline points={`${PAD},${H} ${points} ${W - PAD},${H}`} className={styles.sparkFill} />
      <polyline points={points} className={styles.sparkLine} />
    </svg>
  );
}
