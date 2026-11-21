import { initials } from "./format";
import styles from "./account.module.css";

/** Gradient monogram; decorative (the surrounding control carries the name). */
export default function Avatar({ name, size = 30 }: { name: string; size?: number }) {
  return (
    <span className={styles.avatar} style={{ width: size, height: size, fontSize: Math.round(size * 0.38) }} aria-hidden>
      {initials(name)}
    </span>
  );
}
