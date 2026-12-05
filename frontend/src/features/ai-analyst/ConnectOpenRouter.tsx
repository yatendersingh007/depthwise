"use client";

import { useState } from "react";
import { toFormError } from "../account-ui/api";
import { startOpenRouterConnect } from "./api";

/**
 * "Connect OpenRouter": one click to OpenRouter, back with a key that belongs to the user's own account
 * (they pay OpenRouter directly and can revoke it there). Used above the paste-a-key form and in the analyst panel.
 */
export default function ConnectOpenRouter({ className = "btn small primary", label = "Connect OpenRouter" }: { className?: string; label?: string }) {
  const [state, setState] = useState<{ kind: "idle" } | { kind: "busy" } | { kind: "error"; message: string }>({ kind: "idle" });
  const go = async () => {
    setState({ kind: "busy" });
    try {
      const { url } = await startOpenRouterConnect();
      window.location.assign(url);
    } catch (err) {
      setState({ kind: "error", message: toFormError(err).message });
    }
  };
  return (
    <>
      <button type="button" className={className} onClick={() => void go()} disabled={state.kind === "busy"}>
        {state.kind === "busy" ? "Opening OpenRouter…" : label}
      </button>
      {state.kind === "error" && (
        <span role="alert" style={{ color: "var(--down)", fontSize: "var(--fs-sm)" }}>
          {state.message}
        </span>
      )}
    </>
  );
}
