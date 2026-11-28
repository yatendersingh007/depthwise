/** How long a push unsubscribe may delay signing out. */
const PUSH_TIMEOUT_MS = 5000;

export interface SignOutSteps {
  /** Pushes pending synced changes to the account. */
  flushSync(): Promise<void>;
  /** Removes this device's push subscription from the server (needs the session, so it runs first). */
  removePush(): Promise<void>;
  endServerSession(): Promise<void>;
  stopSync(): void;
  hasUnsyncedChanges(): boolean;
  /** Drops the synced local state (device-only preferences stay). */
  clearLocal(): void;
}

/**
 * Signs this device out: last sync, then alerts stop reaching this browser, then the session ends,
 * then the account's synced local state is cleared so the next person to sign in here starts clean.
 * Local changes that could not be synced (offline) are kept rather than destroyed; they never reach
 * another account (see cloudSync.ts). Rejects when the session could not be ended.
 */
export async function signOut(steps: SignOutSteps, pushTimeoutMs = PUSH_TIMEOUT_MS): Promise<void> {
  await steps.flushSync().catch(() => undefined);
  await Promise.race([steps.removePush().catch(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, pushTimeoutMs))]);
  await steps.endServerSession();
  // Stop first: a view saving its defaults after the clear must not be pushed to the account.
  steps.stopSync();
  if (!steps.hasUnsyncedChanges()) steps.clearLocal();
}
