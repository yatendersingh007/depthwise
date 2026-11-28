import { executeTool, type ToolDeps, type ToolOutcome } from "./tools.js";

/**
 * Limits on what one chat request may ask of the market data behind the tools. The tools share each
 * venue's weight guard with the charts, so a model (or a custom endpoint posing as one) returning
 * hundreds of calls must not turn one request into a burst. Every call still gets a result, so the
 * conversation stays valid; calls over a limit are answered with an error the model can read.
 */
export const MAX_TOOL_CALLS_PER_TURN = 8;
export const MAX_TOOL_CALLS_PER_REQUEST = 24;
export const TOOL_CONCURRENCY = 4;

const TURN_LIMIT_NOTE = `Not run: at most ${MAX_TOOL_CALLS_PER_TURN} tool calls are allowed in one step. Ask for fewer, or answer from what you have.`;
const REQUEST_LIMIT_NOTE = `Not run: this request has used its ${MAX_TOOL_CALLS_PER_REQUEST} tool calls. Answer from what you have.`;

export interface ToolRun {
  /** Runs one turn's calls (capped, at most TOOL_CONCURRENCY at a time) and returns one outcome per call, in order. */
  runTurn<T extends { name: string; input: unknown }>(calls: T[], onStart: (call: T) => void, onDone: (call: T, outcome: ToolOutcome) => void): Promise<ToolOutcome[]>;
}

/** One per chat request: it carries the request-wide call count. */
export function createToolRun(deps: ToolDeps): ToolRun {
  let used = 0;
  return {
    async runTurn(calls, onStart, onDone) {
      const outcomes = new Array<ToolOutcome>(calls.length);
      const runnable: number[] = [];
      calls.forEach((_, i) => {
        if (runnable.length >= MAX_TOOL_CALLS_PER_TURN || used >= MAX_TOOL_CALLS_PER_REQUEST) {
          const outcome = refused(runnable.length >= MAX_TOOL_CALLS_PER_TURN ? TURN_LIMIT_NOTE : REQUEST_LIMIT_NOTE);
          outcomes[i] = outcome;
          onStart(calls[i]);
          onDone(calls[i], outcome);
        } else {
          used++;
          runnable.push(i);
        }
      });
      let next = 0;
      const worker = async () => {
        while (next < runnable.length) {
          const i = runnable[next++];
          onStart(calls[i]);
          outcomes[i] = await executeTool(calls[i].name, calls[i].input, deps);
          onDone(calls[i], outcomes[i]);
        }
      };
      await Promise.all(Array.from({ length: Math.min(TOOL_CONCURRENCY, runnable.length) }, worker));
      return outcomes;
    },
  };
}

const refused = (content: string): ToolOutcome => ({ content, summary: "Tool call limit reached", isError: true });
