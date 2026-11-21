import styles from "./markets.module.css";

const W = 100;
const H = 40;

/** A small area sparkline (stretches to its container's width). */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  if (values.length < 2) return null;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const pts = values.map((v, i) => [(i / (values.length - 1)) * W, H - 2 - ((v - min) / span) * (H - 4)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`).join("");
  return (
    <svg className={styles.spark} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <path className={styles.sparkArea} d={`${line}L${W},${H}L0,${H}Z`} />
      <path className={styles.sparkLine} d={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Positive/negative bars around a zero line (funding history). */
export function SignedBars({ values, label }: { values: number[]; label: string }) {
  if (values.length === 0) return null;
  const peak = Math.max(...values.map(Math.abs)) || 1;
  const step = W / values.length;
  const mid = H / 2;
  return (
    <svg className={styles.spark} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label}>
      <line className={styles.zero} x1={0} x2={W} y1={mid} y2={mid} vectorEffect="non-scaling-stroke" />
      {values.map((v, i) => {
        const h = Math.max(0.6, (Math.abs(v) / peak) * (mid - 1));
        return <rect key={i} className={v >= 0 ? styles.fundUp : styles.fundDown} x={i * step + step * 0.15} width={step * 0.7} y={v >= 0 ? mid - h : mid} height={h} rx={0.6} />;
      })}
    </svg>
  );
}
