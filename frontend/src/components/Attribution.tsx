"use client";

import { useRegisterCredit } from "@/lib/dataCredits";

/**
 * The credit line a data source requires right beside its values (data-lic-1b): "Source text" as a
 * link, plus any fixed notice the source demands (FRED). Also registers the credit with the footer
 * while mounted. `id` is the source id, so several panels of one source credit it once.
 */
export function SourceCredit({ id, credit, className }: { id: string; credit: { text: string; url: string; notice?: string }; className?: string }) {
  useRegisterCredit({ id, ...credit });
  return (
    <p className={`source-credit${className ? ` ${className}` : ""}`}>
      <a href={credit.url} target="_blank" rel="noopener noreferrer">
        {credit.text}
      </a>
      {credit.notice && <span className="source-credit-notice"> {credit.notice}</span>}
    </p>
  );
}
