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
