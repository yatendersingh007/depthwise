"use client";

import { useCallback, useEffect, useState } from "react";
import { browserTimeZone, fetchBillingConfig, fetchSubscription, type BillingConfig, type Subscription } from "./billing";

export interface BillingState {
  /** Null until loaded, and on backends without billing (treated as "checkout off"). */
  config: BillingConfig | null;
  subscription: Subscription | null;
  setSubscription(sub: Subscription | null): void;
  /** Re-reads the subscription; resolves to the plan the server now grants. */
  reloadSubscription(): Promise<string | null>;
}

/** Billing config (public keys, which currencies are on) and the signed-in user's subscription. */
export function useBilling(signedIn: boolean): BillingState {
  const [config, setConfig] = useState<BillingConfig | null>(null);
  const [subscription, setSubscription] = useState<Subscription | null>(null);

  useEffect(() => {
    let live = true;
    fetchBillingConfig(browserTimeZone())
      .then((c) => live && setConfig(c))
      .catch(() => live && setConfig(null));
    return () => {
      live = false;
    };
  }, []);

  const reloadSubscription = useCallback(async () => {
    try {
      const res = await fetchSubscription();
      setSubscription(res.subscription);
      return res.plan;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    if (signedIn) void reloadSubscription();
    else setSubscription(null);
  }, [signedIn, reloadSubscription]);

  return { config, subscription, setSubscription, reloadSubscription };
}
