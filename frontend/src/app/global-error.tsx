"use client";

import { useEffect } from "react";

/**
 * Shown when the root layout itself crashes. It replaces the layout, so it renders its own document and
 * globals.css is not loaded: plain markup only. A full reload is the only reliable recovery here.
 */
export default function GlobalError({ error }: { error: unknown }) {
  useEffect(() => {
    console.error("[global error]", error);
  }, [error]);
  return (
    <html lang="en">
      <body>
        <main role="alert" style={{ padding: 24, fontFamily: "system-ui, sans-serif" }}>
          <h1>Something went wrong.</h1>
          <p>Depthbeam hit an unexpected error.</p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload
          </button>
        </main>
      </body>
    </html>
  );
}
