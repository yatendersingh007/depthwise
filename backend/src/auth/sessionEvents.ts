import { EventEmitter } from "node:events";

/**
 * Raised after sessions are deleted (logout, password change, account deletion or takeover) so
 * long-lived consumers such as authenticated WebSocket feeds re-check theirs at once.
 */
export const sessionEvents = new EventEmitter();
sessionEvents.setMaxListeners(0);

export const sessionsRevoked = (userId: string) => void sessionEvents.emit("revoked", userId);
