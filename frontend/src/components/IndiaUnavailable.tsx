"use client";

import { useAuth } from "@/hooks/useAuth";
import { ACCOUNT_OVERLAY } from "@/lib/account";
import { unavailableView } from "@/lib/indianData";
import { useWorkspace } from "@/lib/workspace";

/**
 * The quiet in-chart state for an Indian (DHAN:) market the server won't serve this visitor: the
 * data comes only through the server's own Dhan login. Signed out, it offers Sign in (the owner may
 * simply be signed out); otherwise there is nothing to do here, so it offers nothing.
 */
export default function IndiaUnavailable({ symbol }: { symbol: string }) {
  const auth = useAuth();
  const ws = useWorkspace();
  const view = unavailableView(auth.status === "authenticated");
  return (
    <div className="chart-overlay india-unavailable" role="status" data-testid="india-unavailable">
      <div className="india-card">
        <span className="india-flag" aria-hidden>
          IN
        </span>
        <p>
          <b>{view.text}</b>
          <small>{symbol.replace(/^DHAN:/, "")} · NSE, BSE and MCX charts are served through the site&apos;s own data feed.</small>
        </p>
        {view.signIn && auth.status !== "loading" && (
          <button type="button" className="btn primary small" onClick={() => ws.openOverlay(ACCOUNT_OVERLAY.signIn)}>
            Sign in
          </button>
        )}
      </div>
    </div>
  );
}
