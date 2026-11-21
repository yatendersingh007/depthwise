"use client";

import { useEffect, useRef } from "react";
import type { OverlayProps } from "@/lib/registry";
import type { ConfirmRequest } from "./store";

export interface ConfirmData {
  req: ConfirmRequest;
  resolve: (ok: boolean) => void;
}

const TONE: Record<ConfirmRequest["tone"], string> = { buy: "btn place buy", sell: "btn place sell", danger: "btn danger", neutral: "btn primary" };

/** Modal body for order confirmations. Closing it any other way (Esc, backdrop, ×) answers "no". */
export default function ConfirmDialog({ data, close }: OverlayProps) {
  const { req, resolve } = data as ConfirmData;
  const answered = useRef(false);

  useEffect(
    () => () => {
      if (!answered.current) resolve(false);
    },
    [resolve],
  );

  const answer = (ok: boolean) => {
    answered.current = true;
    resolve(ok);
    close();
  };

  return (
    <div className="exec-confirm">
      {req.live && (
        <div className="exec-banner live" role="alert">
          LIVE: this uses real funds on Binance and cannot be undone.
        </div>
      )}
      <h3>{req.title}</h3>
      <dl>
        {req.rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className="exec-actions">
        <button type="button" className="btn" onClick={() => answer(false)} autoFocus>
          Cancel
        </button>
        <button type="button" className={TONE[req.tone]} onClick={() => answer(true)}>
          {req.confirmLabel}
        </button>
      </div>
    </div>
  );
}
