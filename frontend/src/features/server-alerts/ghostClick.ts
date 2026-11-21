/**
 * How long after opening the sheet ignores clicks. A chart tap opens it under the finger, and the
 * browser's follow-up click from that same tap would otherwise press whatever control it lands on.
 */
export const GHOST_CLICK_MS = 400;

/** True while a click is still too close to the sheet opening to be a deliberate press. */
export function isGhostClick(openedAt: number | null, now: number): boolean {
  return openedAt != null && now - openedAt < GHOST_CLICK_MS;
}
