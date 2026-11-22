"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTickerStream } from "./useMarketSocket";
import type { Notify } from "./useToasts";
import { fetchTickers } from "@/lib/api";
import { onRemoteStateApplied } from "@/lib/cloudSync";
import { chime } from "@/lib/sound";
import { loadJson, saveJson } from "@/lib/storage";
import * as paper from "@/lib/paper";

const STORAGE_KEY = "tradeview:paper";

/**
 * The paper-trading account. Watches the live price of the focused symbol and
 * of every symbol with a position or working order, and fills orders and
 * stop-loss / take-profit levels as prices arrive (about once a second, so
 * very brief spikes between updates can be missed). Runs only while the page is open.
 */
export function usePaperTrading(focusSymbol: string, notify: Notify) {
  const [account, setAccountState] = useState<paper.PaperAccount>(() => paper.newAccount());
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [hydrated, setHydrated] = useState(false);
  const accRef = useRef(account);
  const pricesRef = useRef(prices);

  const setAccount = useCallback((a: paper.PaperAccount) => {
    accRef.current = a;
    setAccountState(a);
  }, []);

  const announce = useCallback(
    (events: paper.PaperEvent[]) => {
      for (const e of events) notify(e);
      if (events.some((e) => e.kind === "fill")) chime([660, 990]);
    },
    [notify],
  );

  useEffect(() => {
    const restore = () => setAccount(paper.restoreAccount(loadJson<unknown>(STORAGE_KEY, null)));
    restore();
    setHydrated(true);
    // Reload when cloud sync replaces the account; a price-driven fill would otherwise save the stale one over it.
    return onRemoteStateApplied((keys) => {
      if (keys.includes(STORAGE_KEY)) restore();
    });
  }, [setAccount]);

  useEffect(() => {
    if (hydrated) saveJson(STORAGE_KEY, account);
  }, [hydrated, account]);

  const watched = [...new Set([focusSymbol, ...Object.keys(account.positions), ...account.orders.map((o) => o.symbol)])].sort();
  const watchKey = watched.join(",");

  // Seed prices by REST so P&L shows before the first streamed tick.
  useEffect(() => {
    const missing = watchKey.split(",").filter((s) => s && pricesRef.current[s] == null);
    if (missing.length === 0) return;
    fetchTickers(missing)
      .then((list) => {
        const next = { ...pricesRef.current };
        for (const t of list) next[t.symbol] ??= t.price;
        pricesRef.current = next;
        setPrices(next);
      })
      .catch(() => {});
  }, [watchKey]);

  useTickerStream(watched, (t) => {
    pricesRef.current = { ...pricesRef.current, [t.symbol]: t.price };
    setPrices(pricesRef.current);
    const r = paper.onPrice(accRef.current, t.symbol, t.price, Date.now());
    if (r.account !== accRef.current) setAccount(r.account);
    announce(r.events);
  });

  const run = useCallback(
    (r: paper.Result) => {
      if (r.error) return r.error;
      if (r.account !== accRef.current) setAccount(r.account);
      announce(r.events);
      return null;
    },
    [announce, setAccount],
  );

  /** Returns an error message when the order is rejected, otherwise null. */
  const placeOrder = useCallback(
    (req: paper.OrderRequest) => run(paper.placeOrder(accRef.current, req, pricesRef.current[req.symbol], Date.now())),
    [run],
  );

  const closePosition = useCallback(
    (symbol: string) => run(paper.closePosition(accRef.current, symbol, pricesRef.current[symbol], Date.now())),
    [run],
  );

  const cancelOrder = useCallback((id: string) => setAccount(paper.cancelOrder(accRef.current, id)), [setAccount]);

  const setBracket = useCallback(
    (symbol: string, b: { sl?: number | null; tp?: number | null }) => setAccount(paper.setBracket(accRef.current, symbol, b)),
    [setAccount],
  );

  /** Chart line ids: `pos:SYM`, `sl:SYM`, `tp:SYM`, `ord:ID`. */
  const moveLine = useCallback(
    (id: string, price: number) => {
      const [kind, key] = splitId(id);
      if (kind === "ord") setAccount(paper.moveOrder(accRef.current, key, price));
      else if (kind === "sl") setAccount(paper.setBracket(accRef.current, key, { sl: price }));
      else if (kind === "tp") setAccount(paper.setBracket(accRef.current, key, { tp: price }));
    },
    [setAccount],
  );

  const cancelLine = useCallback(
    (id: string) => {
      const [kind, key] = splitId(id);
      if (kind === "ord") cancelOrder(key);
      else if (kind === "sl") setBracket(key, { sl: null });
      else if (kind === "tp") setBracket(key, { tp: null });
      else if (kind === "pos") {
        const err = closePosition(key);
        if (err) notify({ kind: "error", title: `Couldn't close ${key}`, body: err });
      }
    },
    [cancelOrder, setBracket, closePosition, notify],
  );

  /** A fresh account; `currency` switches what it settles in (e.g. to trade a USDC or BTC pair). */
  const reset = useCallback(
    (balance: number, currency?: string) => setAccount(paper.newAccount(balance, accRef.current.feePct, currency || accRef.current.currency)),
    [setAccount],
  );

  return { account, prices, placeOrder, closePosition, cancelOrder, setBracket, moveLine, cancelLine, reset };
}

export type PaperTrading = ReturnType<typeof usePaperTrading>;

function splitId(id: string): [string, string] {
  const i = id.indexOf(":");
  return [id.slice(0, i), id.slice(i + 1)];
}
