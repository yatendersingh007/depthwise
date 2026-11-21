import { soundAllowed } from "./account";

/** Short tones via Web Audio, so no sound file is needed. */
let ctx: AudioContext | null = null;

// Browsers only allow audio after a user gesture, so unlock it on the first press.
if (typeof window !== "undefined") {
  window.addEventListener(
    "pointerdown",
    () => {
      try {
        ctx ??= new AudioContext();
        void ctx.resume();
      } catch {}
    },
    { once: true, capture: true },
  );
}

/**
 * Plays the given frequencies one after another (alerts: a rising two-tone chime).
 * Silent when the user turned sounds off or is inside quiet hours (Settings > Notifications).
 */
export function chime(freqs: number[] = [880, 1320]) {
  if (!ctx || !soundAllowed()) return;
  try {
    if (ctx.state === "suspended") void ctx.resume();
    const start = ctx.currentTime;
    freqs.forEach((freq, k) => {
      const t = start + k * 0.18;
      const osc = ctx!.createOscillator();
      const gain = ctx!.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      osc.connect(gain).connect(ctx!.destination);
      osc.start(t);
      osc.stop(t + 0.17);
    });
  } catch {}
}
