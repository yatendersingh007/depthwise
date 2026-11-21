"use client";

import { useEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { rovingIndex } from "@/lib/a11y";
import type { PanelTab } from "@/lib/registry";

/** One tab of a sidebar/dock, built-in or registered. */
export interface TabItem {
  id: string;
  title: string;
  icon?: ReactNode;
  badge?: ReactNode;
  render: () => ReactNode;
  keepMounted?: boolean;
}

/** Adapts registered panel tabs to tab items. */
export const fromRegistry = (tabs: readonly PanelTab[]): TabItem[] =>
  tabs.map(({ id, title, icon, badge: Badge, component: Panel, keepMounted }) => ({
    id,
    title,
    icon,
    keepMounted,
    badge: Badge ? <Badge /> : undefined,
    render: () => <Panel />,
  }));

export const tabId = (scope: string, id: string) => `${scope}-tab-${id}`;
export const panelId = (scope: string, id: string) => `${scope}-panel-${id}`;

/** ARIA wiring for the panel of a `<SegTabs>` tab. */
export const tabPanelProps = (scope: string, id: string) => ({ id: panelId(scope, id), role: "tabpanel", "aria-labelledby": tabId(scope, id) });

/**
 * Marks which edges of a horizontally scrolling strip hide content (`data-fade`), and
 * lets a vertical wheel scroll it sideways.
 */
function useOverflowFade(ref: RefObject<HTMLElement | null>, itemCount: number) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const start = el.scrollLeft > 1;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      const fade = start && end ? "both" : start ? "start" : end ? "end" : null;
      if (fade) el.dataset.fade = fade;
      else delete el.dataset.fade;
    };
    const onWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    const resize = new ResizeObserver(update);
    resize.observe(el);
    for (const child of el.children) resize.observe(child);
    el.addEventListener("scroll", update, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: false });
    update();
    return () => {
      resize.disconnect();
      el.removeEventListener("scroll", update);
      el.removeEventListener("wheel", onWheel);
    };
  }, [ref, itemCount]);
}

/**
 * Pill tab strip (WAI-ARIA tabs: arrow keys move, Home/End jump).
 * `toggle` lets a click on the selected tab deselect it (the dock collapses).
 */
export function TabStrip({
  scope,
  items,
  selected,
  onSelect,
  label,
  toggle = false,
}: {
  scope: string;
  items: TabItem[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  label: string;
  toggle?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useOverflowFade(ref, items.length);
  // Keep the selected tab visible inside the strip (without scrolling the page).
  useEffect(() => {
    const strip = ref.current;
    const tab = selected ? strip?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(selected)}"]`) : null;
    if (!strip || !tab) return;
    const left = tab.offsetLeft; // .pill-tabs is the offset parent
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (left + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = left + tab.offsetWidth - strip.clientWidth;
  }, [selected]);
  const onKey = (e: KeyboardEvent) => {
    const i = items.findIndex((t) => t.id === (document.activeElement as HTMLElement)?.dataset.tab);
    if (i < 0) return;
    const to = { ArrowRight: i + 1, ArrowDown: i + 1, ArrowLeft: i - 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
    if (to == null) return;
    e.preventDefault();
    const next = items[(to + items.length) % items.length];
    onSelect(next.id);
    ref.current?.querySelector<HTMLElement>(`[data-tab="${next.id}"]`)?.focus();
  };
  const focusable = selected ?? items[0]?.id;
  return (
    <div className="pill-tabs" role="tablist" aria-label={label} ref={ref} onKeyDown={onKey}>
      {items.map((t) => {
        const on = t.id === selected;
        return (
          <button
            key={t.id}
            id={tabId(scope, t.id)}
            data-tab={t.id}
            role="tab"
            aria-selected={on}
            aria-controls={on ? panelId(scope, t.id) : undefined}
            tabIndex={t.id === focusable ? 0 : -1}
            className={`pill-tab ${on ? "active" : ""}`}
            onClick={() => onSelect(toggle && on ? null : t.id)}
          >
            {t.icon}
            <span className="pill-tab-title">{t.title}</span>
            {t.badge}
          </button>
        );
      })}
    </div>
  );
}

/** Panels for a tab strip; keep-mounted panels stay in the DOM while hidden. */
export function TabPanels({ scope, items, selected, className }: { scope: string; items: TabItem[]; selected: string | null; className: string }) {
  return (
    <>
      {items.map((t) => {
        const on = t.id === selected;
        if (!on && !t.keepMounted) return null;
        return (
          <div key={t.id} id={panelId(scope, t.id)} role="tabpanel" aria-labelledby={tabId(scope, t.id)} className={className} hidden={!on}>
            {t.render()}
          </div>
        );
      })}
    </>
  );
}

/**
 * Compact segmented tabs (`.tester-tabs`) for switching views inside a panel, with
 * WAI-ARIA tabs keyboard support. Pair the panel with `tabPanelProps(scope, selected)`.
 */
export function SegTabs<T extends string>({
  scope,
  label,
  tabs,
  selected,
  onSelect,
}: {
  scope: string;
  label: string;
  tabs: readonly (readonly [id: T, title: ReactNode])[];
  selected: T;
  onSelect: (id: T) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const onKey = (e: KeyboardEvent) => {
    const i = tabs.findIndex(([id]) => id === selected);
    const to = rovingIndex(e.key, i, tabs.length, "horizontal") ?? rovingIndex(e.key, i, tabs.length, "vertical");
    if (to == null) return;
    e.preventDefault();
    const [next] = tabs[to];
    onSelect(next);
    ref.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };
  return (
    <div className="tester-tabs" role="tablist" aria-label={label} ref={ref} onKeyDown={onKey}>
      {tabs.map(([id, title]) => {
        const on = id === selected;
        return (
          <button
            key={id}
            type="button"
            id={tabId(scope, id)}
            data-tab={id}
            role="tab"
            aria-selected={on}
            aria-controls={on ? panelId(scope, id) : undefined}
            tabIndex={on ? 0 : -1}
            className={on ? "active" : undefined}
            onClick={() => onSelect(id)}
          >
            {title}
          </button>
        );
      })}
    </div>
  );
}
