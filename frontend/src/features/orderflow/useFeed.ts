"use client";

import { useEffect, useState } from "react";
import type { FootprintFeed, HeatmapFeed } from "./feeds";

interface Registry<F> {
  acquire(symbol: string): F;
  release(feed: F): void;
}

/** Holds the shared feed for `symbol` (null = none) while mounted and re-renders when it changes. */
export function useFeed<F extends HeatmapFeed | FootprintFeed>(registry: Registry<F>, symbol: string | null): F | null {
  const [feed, setFeed] = useState<F | null>(null);
  const [, setVersion] = useState(0);
  useEffect(() => {
    if (!symbol) {
      setFeed(null);
      return;
    }
    const f = registry.acquire(symbol);
    setFeed(f);
    setVersion(f.version);
    const off = f.subscribe(() => setVersion(f.version));
    return () => {
      off();
      registry.release(f);
    };
  }, [registry, symbol]);
  return feed?.symbol === symbol ? feed : null;
}
