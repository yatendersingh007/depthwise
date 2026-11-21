import type { BacktestJob, BacktestOutput } from "./job";
import type { Combo } from "./optimizer";
import type { BatchRow } from "./walkforward";

/** Main thread → strategy worker. Each worker serves exactly one request, then is terminated. */
export type WorkerRequest = { kind: "run"; job: BacktestJob } | { kind: "batch"; job: BacktestJob; combos: Combo[] };

/** Strategy worker → main thread. */
export type WorkerResponse =
  | { kind: "result"; output: BacktestOutput }
  | { kind: "progress"; done: number }
  | { kind: "batch"; rows: BatchRow[] }
  | { kind: "error"; message: string };
