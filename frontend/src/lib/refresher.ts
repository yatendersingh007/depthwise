/**
 * Runs a loader so that no request is lost half-way. The Markets panel used to abort its in-flight
 * price request whenever the rows on screen changed (a scroll, a re-sort), and the rows that request
 * would have filled stayed "—" until the next poll. Here a run requested while another is in flight
 * is queued instead (one pending run; the loader reads the newest rows when it starts), nothing is
 * aborted, and a failed run is tried again after short delays.
 */
export interface Refresher {
  /** Runs the loader now, or right after the run in flight. Never overlaps, never aborts. */
  run(): void;
  /** No further runs (a run in flight finishes but is not retried). */
  stop(): void;
  /** Runs started so far, retries included (tests). */
  readonly attempts: number;
}

export function createRefresher(
  load: () => Promise<void>,
  opts: {
    /** Delays before each retry of a failed run; none = no retry. */
    retryMs?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
    /** Whether a failure should be retried (an access refusal will not get better; default: all but aborts). */
    retryable?: (err: unknown) => boolean;
  } = {},
): Refresher {
  const retries = opts.retryMs ?? [1000, 3000];
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const retryable = opts.retryable ?? ((err: unknown) => !(err instanceof DOMException && err.name === "AbortError"));
  let running = false;
  let queued = false;
  let stopped = false;
  let attempts = 0;

  async function attempt() {
    for (let i = 0; ; i++) {
      attempts++;
      try {
        await load();
        return;
      } catch (err) {
        if (stopped || i >= retries.length || !retryable(err)) return;
        await sleep(retries[i]);
        if (stopped) return;
      }
    }
  }

  async function drain() {
    running = true;
    try {
      do {
        queued = false;
        await attempt();
      } while (queued && !stopped);
    } finally {
      running = false;
    }
  }

  return {
    run() {
      if (stopped) return;
      if (running) queued = true;
      else void drain();
    },
    stop() {
      stopped = true;
    },
    get attempts() {
      return attempts;
    },
  };
}
