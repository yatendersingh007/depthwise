"use client";

import { useEffect } from "react";
import { isChunkLoadError } from "@/components/ErrorBoundary";

/** Last-resort boundary for a crash that no panel boundary caught. Sits inside the root layout, so the theme still applies. */
export default function RouteError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error("[route error]", error);
  }, [error]);
  return (
    <main className="empty-state" role="alert">
      <h1>Something went wrong.</h1>
      <p>Depthbeam hit an unexpected error.</p>
      <button type="button" className="btn primary" onClick={() => (isChunkLoadError(error) ? window.location.reload() : retry())}>
        Try again
      </button>
    </main>
  );
}
