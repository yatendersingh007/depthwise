/**
 * Connection state of the shared market socket as plain data, so the grace period and the
 * reconnect backoff can be tested without a socket or a clock. The socket feeds it events and
 * reads back what to show and how long to wait.
 */
export type SocketStatus = "connecting" | "open" | "closed";

/** A dropped socket shows nothing for this long, so a brief blip stays invisible. */
export const GRACE_MS = 2000;
/** Wait before the first reconnect; doubles per failed attempt up to the cap. */
export const BACKOFF_START_MS = 1000;
export const BACKOFF_MAX_MS = 15_000;
/** A deliberate reconnect (sign-in or sign-out) is retried quickly. */
export const QUICK_RETRY_MS = 250;

export interface ConnState {
  status: SocketStatus;
  /** When the socket was last known up, ended: null while it is open. */
  downSince: number | null;
  /** Delay before the next reconnect attempt. */
  retryMs: number;
  /** The socket has been open at least once (tells "Connecting" from "Reconnecting"). */
  everOpened: boolean;
}

export const initialConn = (now: number): ConnState => ({ status: "connecting", downSince: now, retryMs: BACKOFF_START_MS, everOpened: false });

export const connecting = (s: ConnState): ConnState => ({ ...s, status: "connecting" });

export const opened = (): ConnState => ({ status: "open", downSince: null, retryMs: BACKOFF_START_MS, everOpened: true });

/** The socket dropped (or an attempt failed): the down time keeps counting from the first drop. */
export const closed = (s: ConnState, now: number): ConnState => ({ ...s, status: "closed", downSince: s.downSince ?? now });

/** The wait before the next attempt, and the state with the following wait already doubled. */
export function nextRetry(s: ConnState): { delayMs: number; state: ConnState } {
  return { delayMs: s.retryMs, state: { ...s, retryMs: Math.min(s.retryMs * 2, BACKOFF_MAX_MS) } };
}

/** Makes the next attempt quick (a deliberate reconnect), without touching the backoff afterwards. */
export const quickRetry = (s: ConnState): ConnState => ({ ...s, retryMs: QUICK_RETRY_MS });

/** True once the socket has been down longer than the grace period. */
export const isReconnecting = (s: ConnState, now: number): boolean => s.downSince != null && now - s.downSince >= GRACE_MS;

/** Milliseconds until the indicator is due, or null when the socket is up or it is already due. */
export function graceLeftMs(s: ConnState, now: number): number | null {
  if (s.downSince == null || isReconnecting(s, now)) return null;
  return Math.max(0, s.downSince + GRACE_MS - now);
}

/** The text of the indicator, or null while nothing should show. */
export function indicatorText(s: ConnState, now: number): string | null {
  if (!isReconnecting(s, now)) return null;
  return s.everOpened ? "Reconnecting..." : "Connecting...";
}
