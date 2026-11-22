"use client";

import { useEffect, useRef, useState } from "react";
import { scriptUrl, WIDGET_CREDIT, WIDGET_DELAY_LABEL, type WidgetKind } from "./widgets";
import styles from "./markets-data.module.css";

/**
 * One TradingView embed, loaded exactly the way TradingView documents it: a container with the
 * vendor's class names, their loader script from s3.tradingview.com, and the JSON configuration as
 * the script's text. We never restyle, hide or cover anything inside it (data-lic-1c); our own UI
 * stays outside the container. The credit link below it uses the vendor's copyright slot.
 */
export default function TradingViewWidget({ kind, config, label, className }: { kind: WidgetKind; config: Record<string, unknown>; label: string; className?: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  const json = JSON.stringify(config);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    setState("loading");
    host.replaceChildren();
    const widget = document.createElement("div");
    widget.className = "tradingview-widget-container__widget";
    host.appendChild(widget);
    const script = document.createElement("script");
    script.type = "text/javascript";
    script.src = scriptUrl(kind);
    script.async = true;
    script.text = json;
    script.onerror = () => setState("error");
    // The loader replaces its placeholder with an iframe; that is when the widget is up.
    const seen = new MutationObserver(() => {
      if (host.querySelector("iframe")) {
        setState("ready");
        seen.disconnect();
      }
    });
    seen.observe(host, { childList: true, subtree: true });
    // The loader reads `currentScript.parentNode` when it runs. Appending on the next tick means a
    // StrictMode re-run (or a mount that is gone at once) never starts a script at all, and a script
    // that is already loading when we unmount is parked, still attached, until it has run.
    let started = false;
    let settled = false;
    const settle = () => {
      settled = true;
    };
    script.addEventListener("load", settle);
    script.addEventListener("error", settle);
    const start = setTimeout(() => {
      started = true;
      host.appendChild(script);
    }, 0);
    return () => {
      clearTimeout(start);
      seen.disconnect();
      script.onerror = null;
      if (started && !settled) {
        const park = document.createElement("div");
        park.hidden = true;
        park.append(...host.childNodes);
        document.body.appendChild(park);
        const done = () => park.remove();
        script.addEventListener("load", done);
        script.addEventListener("error", done);
        return;
      }
      host.replaceChildren();
    };
  }, [kind, json, attempt]);

  return (
    <figure className={`${styles.widget} ${className ?? ""}`} aria-label={label}>
      <div className={styles.widgetFrame}>
        {state === "loading" && <div className={`skeleton ${styles.widgetSkeleton}`} aria-hidden />}
        {state === "error" && (
          <div className={styles.widgetError} role="alert">
            <div className="empty-state">The TradingView widget could not load. A content blocker or a lost connection can stop it.</div>
            <button className="btn small" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          </div>
        )}
        <div ref={hostRef} className="tradingview-widget-container" style={{ height: "100%", width: "100%" }} />
      </div>
      {/* Our "Delayed" label sits outside the vendor's copyright slot, which we don't style. */}
      <figcaption className={styles.widgetCaption}>
        <span>{WIDGET_DELAY_LABEL} ·</span>
        <div className="tradingview-widget-copyright">
          <a href="https://www.tradingview.com/" rel="noopener nofollow" target="_blank">
            {WIDGET_CREDIT}
          </a>
        </div>
      </figcaption>
    </figure>
  );
}
