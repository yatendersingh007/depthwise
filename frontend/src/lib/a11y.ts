import type { KeyboardEvent } from "react";

/** Keyboard activation (Enter/Space) for non-button elements given role="button". */
export const activateOnKey = (fn: () => void) => (e: KeyboardEvent) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fn();
  }
};

/** Target index for a roving-focus key (Arrow*, Home, End) among `count` items, wrapping; null for other keys. */
export function rovingIndex(key: string, current: number, count: number, axis: "vertical" | "horizontal" = "vertical"): number | null {
  if (count === 0) return null;
  const [prev, next] = axis === "vertical" ? ["ArrowUp", "ArrowDown"] : ["ArrowLeft", "ArrowRight"];
  // From "nothing focused" (current < 0), Up enters at the last item rather than the second-to-last.
  const to = key === next ? current + 1 : key === prev ? (current < 0 ? count - 1 : current - 1) : key === "Home" ? 0 : key === "End" ? count - 1 : null;
  return to == null ? null : (to + count) % count;
}

/** Key of the item that owns a roving list's single tab stop: the remembered one while it still exists, else the first. */
export function rovingStop<K>(keys: readonly K[], remembered: K | null): K | null {
  return remembered != null && keys.includes(remembered) ? remembered : (keys[0] ?? null);
}

/**
 * onKeyDown for a roving list whose items carry `data-rove={group}` and `data-key`; the items may span
 * several containers under `scope`. Moves focus and reports the new stop key.
 */
export function roveKeys(scope: string, group: string, setStop: (key: string) => void) {
  return (e: KeyboardEvent<HTMLElement>) => {
    const root = e.currentTarget.closest(scope) ?? e.currentTarget;
    const items = [...root.querySelectorAll<HTMLElement>(`[data-rove="${group}"]`)];
    const to = rovingIndex(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
    if (to == null) return;
    e.preventDefault();
    setStop(items[to].dataset.key ?? "");
    items[to].focus();
  };
}

const MENU_ITEMS = '[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled]), [role="menuitemcheckbox"]:not([disabled])';

/** Up/Down/Home/End between the items of a `role="menu"` (WAI-ARIA menu pattern). Attach to the menu's onKeyDown. */
export function menuKeys(e: KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(MENU_ITEMS)];
  const to = rovingIndex(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (to == null) return;
  e.preventDefault();
  items[to].focus();
}

/** Focuses a just-opened menu's checked item, or its first item. */
export function focusMenuItem(menu: HTMLElement | null) {
  (menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu?.querySelector<HTMLElement>(MENU_ITEMS))?.focus();
}
