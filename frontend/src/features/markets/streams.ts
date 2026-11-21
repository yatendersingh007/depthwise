"use client";

import { useEffect, useRef } from "react";
import { subscribeStream } from "@/hooks/useMarketSocket";
import type { Liquidation, MarkInfo } from "@/lib/types";

/** Live mark price and funding of a Binance USD-M perpetual (about once a second). */
export function useMarkStream(symbol: string | null, onMark: (mark: MarkInfo) => void) {
  const cb = useRef(onMark);
  cb.current = onMark;
  useEffect(() => {
    if (!symbol) return;
    return subscribeStream({ channel: "mark", symbol }, (msg) => {
      if (msg.type === "mark") cb.current(msg.mark);
    });
  }, [symbol]);
}

/** Batches of liquidations for one perpetual, or every one for "ALL". */
export function useLiquidationStream(symbol: string, onBatch: (list: Liquidation[]) => void) {
  const cb = useRef(onBatch);
  cb.current = onBatch;
  useEffect(
    () =>
      subscribeStream({ channel: "liquidations", symbol }, (msg) => {
        if (msg.type === "liquidations") cb.current(msg.liquidations);
      }),
    [symbol],
  );
}
