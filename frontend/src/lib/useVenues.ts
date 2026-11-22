"use client";

import { useEffect, useSyncExternalStore } from "react";
import { getVenues, instrumentFor, loadInstrument, loadVenues, subscribeInstruments, subscribeVenues, type ExchangeInfo, type Instrument } from "./markets";

/** The venues this server serves (GET /api/markets/exchanges), with the build's list until it answers. */
export function useVenues(): readonly ExchangeInfo[] {
  useEffect(() => {
    void loadVenues();
  }, []);
  return useSyncExternalStore(subscribeVenues, getVenues, getVenues);
}

const noInstrument = () => null;

/** The instrument behind a market id (tick size, currency, clock); null until it has loaded. */
export function useInstrument(symbol: string): Instrument | null {
  useEffect(() => {
    if (symbol) void loadInstrument(symbol);
  }, [symbol]);
  return useSyncExternalStore(
    subscribeInstruments,
    () => instrumentFor(symbol),
    noInstrument,
  );
}
