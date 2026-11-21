"use client";

import { useEffect, useState } from "react";

/** Date.now(), refreshed every `everyMs` (for countdowns and "ago" labels). */
export function useNow(everyMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(id);
  }, [everyMs]);
  return now;
}
