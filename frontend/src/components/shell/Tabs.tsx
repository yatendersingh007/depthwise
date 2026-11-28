"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useDismiss } from "@/hooks/useDismiss";
import { rovingIndex } from "@/lib/a11y";
import type { PanelTab } from "@/lib/registry";
import { clippedTabs, scrollToReveal } from "@/lib/tabOverflow";
import ErrorBoundary from "@/components/ErrorBoundary";
import { Icon } from "./Icon";

/** One tab of a sidebar/dock, built-in or registered. */
export interface TabItem {
  id: string;
  title: string;
  icon?: ReactNode;
  badge?: ReactNode;
  render: () => ReactNode;
  keepMounted?: boolean;
}

/**
 * Renders a tab's icon or badge inside a boundary that falls back to nothing, so a throwing badge or
 * icon drops out of the tab instead of taking the workspace down. The boundary adds no markup.
 */
export function tabAdornment(node: ReactNode, label: string): ReactNode {
  if (node == null || node === false) return node;
  return (
    <ErrorBoundary label={label} fallback={null}>
      {node}
    </ErrorBoundary>
  );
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

/** Width of the edge fade on an overflowing strip (matches the 28px mask in globals.css). */
const FADE_PX = 28;

/**
 * Marks which edges of a horizontally scrolling strip hide content (`data-fade`), and
 * lets a vertical wheel scroll it sideways. `onClipped` hears which tabs are out of view
 * (a tab under an edge fade counts as out of view).
 */
export function useOverflowFade(ref: RefObject<HTMLElement | null>, itemCount: number, onClipped?: (ids: string[]) => void) {
  const report = useRef(onClipped);
  report.current = onClipped;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      const start = el.scrollLeft > 1;
      const end = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      const fade = start && end ? "both" : start ? "start" : end ? "end" : null;
      if (fade) el.dataset.fade = fade;
      else delete el.dataset.fade;
      if (report.current) {
        const box = el.getBoundingClientRect();
        const inset = FADE_PX / 2;
        const tabs = [...el.querySelectorAll<HTMLElement>("[data-tab]")].map((t) => {
          const r = t.getBoundingClientRect();
          return { id: t.dataset.tab!, left: r.left, right: r.right };
        });
        report.current(clippedTabs({ left: box.left + (start ? inset : 0), right: box.right - (end ? inset : 0) }, tabs));
      }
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

/** Scrolls `id`'s tab fully into view inside the strip (without scrolling the page). */
function revealTab(strip: HTMLElement | null, id: string | null, pad = 0) {
  const tab = id ? strip?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(id)}"]`) : null;
  if (!strip || !tab) return;
  // .pill-tabs is the offset parent.
  const to = scrollToReveal(strip.scrollLeft, strip.clientWidth, tab.offsetLeft, tab.offsetWidth, pad);
  if (to != null) strip.scrollLeft = to;
}

/**
 * Pill tab strip (WAI-ARIA tabs: arrow keys move, Home/End jump).
 * `toggle` lets a click on the selected tab deselect it (the dock collapses).
 * `overflowMenu` adds a button after the strip, shown only while some tabs are scrolled out of
 * view, whose menu lists every tab: nothing is out of reach on a narrow strip.
 */
export function TabStrip({
  scope,
  items,
  selected,
  onSelect,
  label,
  toggle = false,
  overflowMenu = false,
}: {
  scope: string;
  items: TabItem[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  label: string;
  toggle?: boolean;
  overflowMenu?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState<string[]>([]);
  const onClipped = useCallback((ids: string[]) => setClipped((cur) => (cur.join() === ids.join() ? cur : ids)), []);
  useOverflowFade(ref, items.length, overflowMenu ? onClipped : undefined);
  // Keep the selected tab visible inside the strip (clear of the edge fades when there is a menu).
  useEffect(() => revealTab(ref.current, selected, overflowMenu ? FADE_PX : 0), [selected, overflowMenu]);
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
  const strip = (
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
            {tabAdornment(t.icon, `${scope} tab ${t.id} icon`)}
            <span className="pill-tab-title">{t.title}</span>
            {tabAdornment(t.badge, `${scope} tab ${t.id} badge`)}
          </button>
        );
      })}
    </div>
  );
  if (!overflowMenu) return strip;
  return (
    <div className="pill-tabs-wrap">
      {strip}
      {clipped.length > 0 && (
        <TabOverflowMenu
          label={label}
          items={items}
          selected={selected}
          hidden={clipped}
          onPick={(id) => {
            onSelect(id);
            revealTab(ref.current, id, FADE_PX);
            ref.current?.querySelector<HTMLElement>(`[data-tab="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

/** The "more tabs" button and menu of an overflowing strip: every tab, the out-of-view ones marked. */
function TabOverflowMenu({
  label,
  items,
  selected,
  hidden,
  onPick,
}: {
  label: string;
  items: TabItem[];
  selected: string | null;
  hidden: string[];
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };
  const menuRef = useDismiss<HTMLDivElement>(open, (reason) => close(reason === "escape"), { inside: [buttonRef] });
  // Focus the selected (or first) entry when the menu opens.
  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    (menu?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu?.querySelector<HTMLElement>("[role=menuitemradio]"))?.focus();
  }, [open, menuRef]);
  const onMenuKey = (e: KeyboardEvent) => {
    if (e.key === "Tab") return close(false);
    const entries = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? [])];
    const to = rovingIndex(e.key, entries.indexOf(document.activeElement as HTMLElement), entries.length, "vertical");
    if (to == null) return;
    e.preventDefault();
    entries[to]?.focus();
  };
  const out = new Set(hidden);
  const name = `More ${label.toLowerCase()} tabs`;
  return (
    <div className="pill-tabs-more">
      <button
        ref={buttonRef}
        type="button"
        className="icon-btn ghost small pill-tabs-more-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${name}, ${hidden.length} out of view`}
        title={name}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="more" size={16} />
        <span className="pill-tabs-more-count" aria-hidden>
          {hidden.length}
        </span>
      </button>
      {open && (
        <div ref={menuRef} id={menuId} className="dropdown pill-tabs-menu" role="menu" aria-label={name} data-esc-layer="" onKeyDown={onMenuKey}>
          {items.map((t) => (
            <button
              key={t.id}
              type="button"
              role="menuitemradio"
              aria-checked={t.id === selected}
              tabIndex={-1}
              className={`pill-tabs-menu-item ${t.id === selected ? "active" : ""}`}
              data-out-of-view={out.has(t.id) || undefined}
              onClick={() => {
                close(false);
                onPick(t.id);
              }}
            >
              {tabAdornment(t.icon, `tab menu ${t.id} icon`)}
              <span className="pill-tab-title">{t.title}</span>
              {tabAdornment(t.badge, `tab menu ${t.id} badge`)}
            </button>
          ))}
        </div>
      )}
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
            <ErrorBoundary label={`${scope} tab ${t.id}`}>{t.render()}</ErrorBoundary>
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
