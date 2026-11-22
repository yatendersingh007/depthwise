import { useEffect, useSyncExternalStore } from "react";

/**
 * Credit lines of the non-venue data on screen (data-lic-1b). Each panel shows its source's credit
 * right beside the values and also registers it here while mounted, so the footer credits every
 * source on screen, not only the exchange venues.
 */
export interface DataCredit {
  /** Source id, e.g. "cmc". Registrations of the same id count once. */
  id: string;
  text: string;
  url: string;
  notice?: string;
}

/** Holds ref-counted credits; `list()` is stable between changes (for useSyncExternalStore). */
export function createCreditStore() {
  const refs = new Map<string, { credit: DataCredit; n: number }>();
  const listeners = new Set<() => void>();
  let snapshot: readonly DataCredit[] = [];
  const emit = () => {
    snapshot = [...refs.values()].map((r) => r.credit).sort((a, b) => a.text.localeCompare(b.text));
    listeners.forEach((fn) => fn());
  };
  return {
    add(credit: DataCredit): () => void {
      const r = refs.get(credit.id);
      if (r) r.n++;
      else refs.set(credit.id, { credit, n: 1 });
      if (!r) emit();
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const cur = refs.get(credit.id);
        if (!cur) return;
        if (--cur.n <= 0) {
          refs.delete(credit.id);
          emit();
        }
      };
    },
    list: () => snapshot,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

export const dataCredits = createCreditStore();

const EMPTY: readonly DataCredit[] = [];

/** Every data credit currently on screen. */
export const useDataCredits = () => useSyncExternalStore(dataCredits.subscribe, dataCredits.list, () => EMPTY);

/** Registers a credit while the calling component is mounted (null = nothing). */
export function useRegisterCredit(credit: DataCredit | null) {
  const id = credit?.id;
  const text = credit?.text;
  const url = credit?.url;
  const notice = credit?.notice;
  useEffect(() => {
    if (!id || !text || !url) return;
    return dataCredits.add({ id, text, url, notice });
  }, [id, text, url, notice]);
}
