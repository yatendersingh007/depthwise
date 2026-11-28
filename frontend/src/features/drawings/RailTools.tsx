"use client";

import { CHARTS_ONLY_NOTE, isChartsOnly } from "@/lib/markets";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/shell/Icon";
import { rewindOwnsCell, useReplay } from "@/features/layouts-replay/replay/store";
import { useDismiss } from "@/hooks/useDismiss";
import { useWorkspace } from "@/lib/workspace";
import { isTyping, undoOwnedElsewhere } from "./coords";
import CanvasControls from "./CanvasControls";
import { useCoarsePointer } from "./hints";
import { GroupIcon, ToolIcon, UiIcon, type UiIconName } from "./icons";
import { armStamp, isFavorite, redo, setPrefs, setTool, toggleFavorite, undo, useDrawings, getDrawingsState } from "./store";
import { SHORTCUTS_KEY, SHORTCUTS_OVERLAY_ID, resolveKeymap, type ResolvedKeymap } from "./shortcuts";
import {
  ALERT_KEY,
  CURSOR_STYLES,
  ERASER_HELP,
  GROUPS,
  STAMP_SETS,
  STICKERS,
  isDrawingTool,
  isPlanner,
  searchTools,
  sectionsOf,
  shortcutLabel,
  toolDef,
  type CursorStyle,
  type GroupId,
  type ToolDef,
} from "./tools";
import styles from "./drawings.module.css";

/** True on the phone layout, where flyouts open as a bottom sheet. */
const isPhone = () => typeof window !== "undefined" && window.matchMedia("(max-width: 640px)").matches;

/**
 * Global drawing keys: Esc disarms, Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) undo and redo, ? opens the
 * shortcuts sheet. Tool keys are single keys handled by the focused chart (controller.ts), which
 * also handles the alert chord, since it knows the crosshair price.
 */
function useShortcuts(openSheet: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const { tool } = getDrawingsState();
      if (e.key === "Escape") {
        // Only the tool: the chart's own handler leaves the selection for the next Esc (it skips a prevented key).
        if (tool !== "cursor") {
          e.preventDefault();
          setTool("cursor");
        }
        return;
      }
      if (e.key === SHORTCUTS_KEY && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof Element && e.target.closest('[role="dialog"]'))) {
        e.preventDefault();
        openSheet();
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey) return;
      // A panel with its own undo (or any panel, dialog or menu) keeps Ctrl+Z for itself.
      if (e.defaultPrevented || undoOwnedElsewhere(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) undo();
      else if (k === "y" || (k === "z" && e.shiftKey)) redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openSheet]);
}

type OpenMenu = GroupId | "pointer" | null;

/** The drawing tools in the capsule rail: pointer, five tool groups with flyouts, alert, Quick bar, canvas controls, history. */
export default function RailTools() {
  const { tool, prefs, past, future } = useDrawings();
  const ws = useWorkspace();
  const [open, setOpen] = useState<OpenMenu>(null);
  // The bell stays off on a rewound chart: its prices are history, alerts run on the live feed.
  const rewound = rewindOwnsCell(useReplay(), ws.grid?.focus ?? 0, ws.symbol);
  // Indian (charts-only) markets take no alerts.
  const indian = isChartsOnly(ws.symbol);
  const alertOff = rewound || indian;
  const openOverlay = ws.openOverlay;
  const openRef = useRef(openOverlay);
  openRef.current = openOverlay;
  const openSheet = useCallback(() => openRef.current(SHORTCUTS_OVERLAY_ID), []);
  useShortcuts(openSheet);
  const keymap = resolveKeymap(prefs.keymap);
  const starred = prefs.favorites.length;

  return (
    <>
      <PointerGroup keymap={keymap} open={open === "pointer"} onOpen={(o) => setOpen(o ? "pointer" : null)} />
      {GROUPS.map((g) => (
        <ToolGroup key={g.id} group={g.id} label={g.label} keymap={keymap} open={open === g.id} onOpen={(o) => setOpen(o ? g.id : null)} />
      ))}
      <button
        className={`rail-btn ${tool === "alert" ? "active" : ""}`}
        title={indian ? CHARTS_ONLY_NOTE : alertOff ? "Price alerts are off while this chart is rewound" : `Price alert: click a price level. Over the chart, ${shortcutLabel(ALERT_KEY)} starts one at the crosshair price`}
        aria-label="Price alert"
        aria-pressed={tool === "alert"}
        disabled={alertOff && tool !== "alert"}
        onClick={() => setTool(tool === "alert" ? "cursor" : "alert")}
      >
        <UiIcon name="alert" />
      </button>
      {starred > 0 && (
        <button
          className={`rail-btn ${prefs.quickBarHidden ? "" : "active"}`}
          title={`Quick bar: ${starred} starred tool${starred === 1 ? "" : "s"}. ${prefs.quickBarHidden ? "Show it on the chart" : "Put it away (your stars stay)"}`}
          aria-label="Quick bar"
          aria-pressed={!prefs.quickBarHidden}
          onClick={() => setPrefs({ quickBarHidden: !prefs.quickBarHidden })}
        >
          <UiIcon name="quickBar" />
        </button>
      )}
      <div className="draw-sep" />
      <CanvasControls />
      <div className="draw-sep" />
      <button className="rail-btn" title="Undo (Ctrl+Z)" aria-label="Undo" disabled={past.length === 0} onClick={undo}>
        <UiIcon name="undo" />
      </button>
      <button className="rail-btn" title="Redo (Ctrl+Y)" aria-label="Redo" disabled={future.length === 0} onClick={redo}>
        <UiIcon name="redo" />
      </button>
    </>
  );
}

/** Hold a rail group's face this long on touch to open all its tools. */
const LONG_PRESS_MS = 450;

/**
 * Press handling shared by the rail's group buttons: a click arms, a long press on touch, a
 * right-click, Enter, ArrowRight or ArrowDown open the group's menu (the tap that ends a long
 * press arms nothing).
 */
function useGroupButton(arm: () => void, onOpen: (open: boolean) => void) {
  const press = useRef<{ timer: number; fired: boolean } | null>(null);
  const endPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
  };
  return {
    onClick: () => {
      const longPress = press.current?.fired;
      press.current = null;
      if (!longPress) arm();
    },
    onPointerDown: (e: ReactPointerEvent) => {
      endPress();
      press.current = null;
      if (e.pointerType !== "touch") return;
      const p = { timer: 0, fired: false };
      p.timer = window.setTimeout(() => {
        p.fired = true;
        onOpen(true);
      }, LONG_PRESS_MS);
      press.current = p;
    },
    onPointerUp: endPress,
    onPointerCancel: endPress,
    onPointerLeave: endPress,
    onContextMenu: (e: ReactMouseEvent) => {
      e.preventDefault();
      if (press.current?.fired) return; // the long-press timer already opened it
      endPress();
      if (press.current) press.current.fired = true; // swallow the tap that ends the hold
      onOpen(true);
    },
    onKeyDown: (e: ReactKeyboardEvent) => {
      // Enter opens the menu (Space still arms the tool, like a click).
      if (e.key === "Enter" || e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        onOpen(true);
      }
    },
  };
}

/** The small arrow on a group button's corner that opens its menu. */
function Caret({ label, open, onOpen, caretRef }: { label: string; open: boolean; onOpen: (open: boolean) => void; caretRef: RefObject<HTMLButtonElement | null> }) {
  return (
    <button ref={caretRef} className={styles.caret} aria-label={label} title={label} aria-haspopup="menu" aria-expanded={open} onClick={() => onOpen(!open)}>
      <UiIcon name="caret" size={10} />
    </button>
  );
}

const POINTER_ICONS: Record<CursorStyle, UiIconName> = { cross: "cross", dot: "dot", arrow: "cursor" };

/** The pointer button: arms the cursor; its menu picks the pointer style or the eraser. */
function PointerGroup({ keymap, open, onOpen }: { keymap: ResolvedKeymap; open: boolean; onOpen: (open: boolean) => void }) {
  const { tool, prefs } = useDrawings();
  const mainRef = useRef<HTMLButtonElement>(null);
  const caretRef = useRef<HTMLButtonElement>(null);
  const eraser = tool === "eraser";
  const style = CURSOR_STYLES.find((c) => c.id === prefs.cursor) ?? CURSOR_STYLES[0];
  const handlers = useGroupButton(() => setTool("cursor"), onOpen);
  const eraserKey = shortcutLabel(keymap.eraser);

  return (
    <div className={styles.group}>
      <button
        ref={mainRef}
        className={`rail-btn ${tool === "cursor" || eraser ? "active" : ""}`}
        title={`${eraser ? "Eraser is on, click for the cursor" : `Cursor, ${style.label.toLowerCase()} pointer`} (Esc). Shift+click the chart to measure. The arrow opens pointer styles and the eraser`}
        aria-label={eraser ? "Eraser" : `Cursor: ${style.label}`}
        aria-pressed={tool === "cursor" || eraser}
        {...handlers}
      >
        <UiIcon name={eraser ? "eraser" : POINTER_ICONS[prefs.cursor]} />
      </button>
      <Caret label="Pointer styles and eraser" open={open} onOpen={onOpen} caretRef={caretRef} />
      {open && (
        <FlyoutShell
          label="Pointer"
          anchor={mainRef}
          ignore={caretRef}
          onClose={(refocus) => {
            onOpen(false);
            if (refocus) mainRef.current?.focus();
          }}
          help={(focused) => (focused === "eraser" ? ERASER_HELP : (CURSOR_STYLES.find((c) => c.id === focused) ?? style).help)}
        >
          {(close, setFocused) => (
            <>
              <MenuSection title="Pointer style">
                {CURSOR_STYLES.map((c) => {
                  const on = tool === "cursor" && prefs.cursor === c.id;
                  return (
                    <button
                      key={c.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={on}
                      className={`menu-row ${on ? "active" : ""}`}
                      data-nav="row"
                      onFocus={() => setFocused(c.id)}
                      onPointerEnter={() => setFocused(c.id)}
                      onClick={() => {
                        setPrefs({ cursor: c.id });
                        setTool("cursor");
                        close(false);
                      }}
                    >
                      <UiIcon name={POINTER_ICONS[c.id]} />
                      {c.label}
                    </button>
                  );
                })}
              </MenuSection>
              <MenuSection title="Remove">
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={eraser}
                  className={`menu-row ${eraser ? "active" : ""}`}
                  data-nav="row"
                  onFocus={() => setFocused("eraser")}
                  onPointerEnter={() => setFocused("eraser")}
                  onClick={() => {
                    setTool(eraser ? "cursor" : "eraser");
                    close(false);
                  }}
                >
                  <UiIcon name="eraser" />
                  Eraser
                  {eraserKey && (
                    <kbd className={styles.shortcut} aria-label={`Key ${eraserKey}`}>
                      {eraserKey}
                    </kbd>
                  )}
                </button>
              </MenuSection>
            </>
          )}
        </FlyoutShell>
      )}
    </div>
  );
}

function ToolGroup({ group, label, keymap, open, onOpen }: { group: GroupId; label: string; keymap: ResolvedKeymap; open: boolean; onOpen: (open: boolean) => void }) {
  const { tool, prefs } = useDrawings();
  const armed = isDrawingTool(tool) && toolDef(tool).group === group ? toolDef(tool) : null;
  const active = armed != null;
  // The face is the group's own icon; the click arms the group's last tool (named in the label).
  const next = armed ?? toolDef(prefs.groupTool[group]);
  const key = shortcutLabel(keymap[isPlanner(next.id) ? "long" : next.id]);
  const mainRef = useRef<HTMLButtonElement>(null);
  const caretRef = useRef<HTMLButtonElement>(null);
  const handlers = useGroupButton(() => setTool(active ? "cursor" : next.id), onOpen);

  return (
    <div className={styles.group}>
      <button
        ref={mainRef}
        className={`rail-btn ${active ? "active" : ""}`}
        title={`${label}: ${active ? `${next.label} is armed, click to stop` : `click for ${next.label}`}${key ? ` (${key})` : ""}. Enter, the arrow, a right-click or a long press opens all ${label.toLowerCase()} with search`}
        aria-label={`${label}: ${next.label}`}
        aria-pressed={active}
        aria-haspopup="menu"
        aria-expanded={open}
        {...handlers}
      >
        <GroupIcon group={group} />
      </button>
      <Caret label={`All ${label.toLowerCase()} tools`} open={open} onOpen={onOpen} caretRef={caretRef} />
      {open && (
        <ToolFlyout
          group={group}
          label={label}
          keymap={keymap}
          anchor={mainRef}
          ignore={caretRef}
          onClose={(refocus) => {
            onOpen(false);
            if (refocus) mainRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/** A labelled run of rows inside a flyout menu. */
function MenuSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className={styles.menuSection}>
      <div id={id} className={styles.sectionTitle}>
        {title}
      </div>
      {children}
    </div>
  );
}

/** Columns of the stamp grid (Up and Down jump a row of it). */
const STAMP_COLS = 6;

/**
 * Arrow keys inside a flyout: Up/Down walk the rows (and jump a row in the stamp grid), Left/Right
 * move between a row and its star (and along the stamp grid), Home/End jump. Returns true when
 * the key was handled.
 */
function moveFocus(root: HTMLElement, key: string): boolean {
  const all = [...root.querySelectorAll<HTMLElement>("[data-nav]")].filter((el) => !(el as HTMLButtonElement).disabled);
  const rows = all.filter((el) => el.dataset.nav !== "star");
  const active = document.activeElement as HTMLElement | null;
  const focus = (el: HTMLElement | undefined) => {
    el?.focus();
    return true;
  };
  if (active?.tagName === "INPUT") {
    // In the search field only Up and Down leave it; the other keys edit the text.
    if (key === "ArrowDown") return focus(rows[0]);
    if (key === "ArrowUp") return focus(rows[rows.length - 1]);
    return false;
  }
  if (!active || !root.contains(active)) {
    if (key === "ArrowDown" || key === "Home") return focus(rows[0]);
    if (key === "ArrowUp" || key === "End") return focus(rows[rows.length - 1]);
    return false;
  }
  if (active.dataset.nav === "star") {
    if (key === "ArrowLeft") return focus(active.parentElement?.querySelector<HTMLElement>('[data-nav="row"]') ?? undefined);
    if (key === "ArrowUp" || key === "ArrowDown") {
      const row = active.parentElement?.querySelector<HTMLElement>('[data-nav="row"]');
      const i = row ? rows.indexOf(row) : -1;
      return focus(rows[(i + (key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length]);
    }
    return false;
  }
  const i = rows.indexOf(active);
  const inGrid = active.dataset.nav === "cell";
  if (key === "ArrowRight") {
    if (inGrid) return focus(rows[Math.min(rows.length - 1, i + 1)]);
    const star = active.parentElement?.querySelector<HTMLElement>('[data-nav="star"]');
    return star ? focus(star) : false;
  }
  if (key === "ArrowLeft" && inGrid) return focus(rows[Math.max(0, i - 1)]);
  if (key === "ArrowDown" || key === "ArrowUp") {
    const dir = key === "ArrowDown" ? 1 : -1;
    if (inGrid) {
      const target = rows[i + dir * STAMP_COLS];
      if (target?.dataset.nav === "cell") return focus(target);
      // Leave the grid from its edge row to the row before or after it.
      let j = i;
      while (rows[j + dir]?.dataset.nav === "cell") j += dir;
      return focus(rows[(j + dir + rows.length) % rows.length]);
    }
    return focus(rows[(i + dir + rows.length) % rows.length]);
  }
  if (key === "Home") return focus(rows[0]);
  if (key === "End") return focus(rows[rows.length - 1]);
  return false;
}

/**
 * Glass submenu next to a rail button; a bottom sheet on phones. Portaled so the rail's blur and
 * overflow can't clip it. Closes through the shared useDismiss (a press outside, Esc), the close
 * button, or a pick. A help line at the foot describes the row in focus or under the pointer.
 */
function FlyoutShell({
  label,
  anchor,
  ignore,
  onClose,
  help,
  search,
  children,
}: {
  label: string;
  anchor: RefObject<HTMLButtonElement | null>;
  ignore: RefObject<HTMLButtonElement | null>;
  onClose: (refocus: boolean) => void;
  help: (focused: string | null) => string;
  search?: { value: string; onChange: (v: string) => void; placeholder: string };
  children: (close: (refocus: boolean) => void, setFocused: (id: string | null) => void) => ReactNode;
}) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [sheet, setSheet] = useState(false);
  const [focused, setFocused] = useState<string | null>(null);
  const coarse = useCoarsePointer();
  const titleId = useId();
  const helpId = useId();
  const ref = useDismiss<HTMLDivElement>(true, (why) => onClose(why === "escape"), { inside: [anchor, ignore], fieldsOwnEscape: true });

  const place = useCallback(() => {
    const phone = isPhone();
    setSheet(phone);
    const a = anchor.current?.getBoundingClientRect();
    const menu = ref.current;
    if (phone || !a || !menu) return setPos(null);
    const w = menu.offsetWidth;
    const h = menu.offsetHeight;
    const below = a.right + w + 16 > window.innerWidth;
    let left = below ? a.left : a.right + 12;
    let top = below ? a.bottom + 8 : a.top - 6;
    left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
    top = Math.max(8, Math.min(top, window.innerHeight - h - 8));
    setPos({ left, top });
  }, [anchor, ref]);

  useLayoutEffect(() => {
    place();
    // Keyboard and mouse: straight into the search. Touch: the checked row, so no keyboard pops up.
    const input = ref.current?.querySelector<HTMLInputElement>("input[type=search]");
    if (input && !coarse) input.focus();
    else (ref.current?.querySelector<HTMLElement>('[aria-checked="true"][data-nav="row"]') ?? ref.current?.querySelector<HTMLElement>('[data-nav="row"]'))?.focus();
    // Placement only depends on the first render; the menu then keeps its spot while typing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [place]);

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === "ArrowLeft" && !sheet && (e.target as HTMLElement).dataset.nav === "row") {
      e.preventDefault();
      return onClose(true);
    }
    if (ref.current && moveFocus(ref.current, e.key)) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return createPortal(
    <div
      ref={ref}
      className={`dropdown ${styles.flyout} ${sheet ? styles.sheet : ""}`}
      data-esc-layer
      style={sheet ? undefined : { left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
      onKeyDown={onKeyDown}
      onBlur={(e) => {
        // Tabbing away (focus lands on something outside) closes it; Tab inside moves through search, rows and stars.
        const to = e.relatedTarget as Node | null;
        if (to && !ref.current?.contains(to) && !anchor.current?.contains(to) && !ignore.current?.contains(to)) onClose(false);
      }}
    >
      <div className={styles.flyoutHead}>
        <span id={titleId} className={styles.flyoutTitle}>
          {label}
        </span>
        <button type="button" className="icon-btn ghost small" aria-label={`Close ${label.toLowerCase()} menu`} title="Close (Esc)" onClick={() => onClose(true)}>
          <Icon name="close" size={14} />
        </button>
      </div>
      {search && (
        <label className={styles.searchRow}>
          <UiIcon name="search" size={14} />
          <input
            type="search"
            className={styles.searchInput}
            value={search.value}
            placeholder={search.placeholder}
            aria-label={search.placeholder}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => search.onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                // Enter picks the best match.
                e.preventDefault();
                ref.current?.querySelector<HTMLElement>('[data-nav="row"], [data-nav="cell"]')?.click();
                return;
              }
              if (e.key !== "Escape") return;
              // Esc clears a search first, then closes the menu.
              e.preventDefault();
              e.stopPropagation();
              if (search.value) search.onChange("");
              else onClose(true);
            }}
          />
        </label>
      )}
      <div role="menu" aria-labelledby={titleId} aria-describedby={helpId} className={styles.menuBody}>
        {children(onClose, setFocused)}
      </div>
      <p id={helpId} className={styles.helpLine} aria-live="polite">
        <UiIcon name="help" size={13} />
        <span>{help(focused)}</span>
      </p>
    </div>,
    document.body,
  );
}

/** One tool row of a flyout: arms the tool; the star next to it puts it on the Quick bar. */
function ToolRow({ t, keymap, setFocused, close }: { t: ToolDef; keymap: ResolvedKeymap; setFocused: (id: string | null) => void; close: (refocus: boolean) => void }) {
  const { tool, prefs } = useDrawings();
  const on = tool === t.id || (isPlanner(t.id) && isPlanner(tool));
  const key = shortcutLabel(keymap[t.id]);
  const star = isFavorite(prefs, t.id);
  return (
    <div className={styles.rowWrap}>
      <button
        type="button"
        role="menuitemradio"
        aria-checked={on}
        className={`menu-row ${on ? "active" : ""}`}
        data-nav="row"
        title={t.help}
        onFocus={() => setFocused(t.id)}
        onPointerEnter={() => setFocused(t.id)}
        onClick={() => {
          setTool(t.id);
          close(false);
        }}
      >
        <ToolIcon tool={t.id} />
        <span className={styles.rowName}>{t.label}</span>
        {key && (
          <kbd className={styles.shortcut} aria-label={`Key ${key}`}>
            {key}
          </kbd>
        )}
      </button>
      <button
        type="button"
        role="menuitemcheckbox"
        aria-checked={star}
        tabIndex={-1}
        data-nav="star"
        className={`${styles.star} ${star ? styles.starOn : ""}`}
        aria-label={star ? `Take ${t.label} off the Quick bar` : `Add ${t.label} to the Quick bar`}
        title={star ? "On the Quick bar: click to take it off" : "Add to the Quick bar"}
        onFocus={() => setFocused(t.id)}
        onClick={() => toggleFavorite(t.id)}
      >
        <UiIcon name={star ? "starFilled" : "star"} size={14} />
      </button>
    </div>
  );
}

/** Stamp picker: emoji and word stickers; a pick arms the stamp tool with it. */
function StampGrid({ setFocused, close, filter = "" }: { setFocused: (id: string | null) => void; close: (refocus: boolean) => void; filter?: string }) {
  const { tool, prefs } = useDrawings();
  const q = filter.trim().toLowerCase();
  const sets = STAMP_SETS.map((s) => ({ ...s, items: s.items.filter((i) => !q || i.name.toLowerCase().includes(q)) })).filter((s) => s.items.length);
  const stickers = STICKERS.filter((s) => !q || s.toLowerCase().includes(q));
  const pick = (glyph: string) => {
    armStamp(glyph);
    close(false);
  };
  const on = (glyph: string) => tool === "stamp" && prefs.stamp === glyph;
  return (
    <>
      {sets.map((s) => (
        <div key={s.title} role="group" aria-label={`${s.title} emoji`} className={styles.stampGrid}>
          {s.items.map((i) => (
            <button
              key={i.glyph}
              type="button"
              role="menuitemradio"
              aria-checked={on(i.glyph)}
              aria-label={`Stamp: ${i.name}`}
              title={i.name}
              data-nav="cell"
              className={`${styles.stampCell} ${on(i.glyph) ? styles.stampOn : ""}`}
              onFocus={() => setFocused("stamp")}
              onClick={() => pick(i.glyph)}
            >
              <span aria-hidden>{i.glyph}</span>
            </button>
          ))}
        </div>
      ))}
      {stickers.length > 0 && (
        <div role="group" aria-label="Word stickers" className={styles.stickerRow}>
          {stickers.map((s) => (
            <button
              key={s}
              type="button"
              role="menuitemradio"
              aria-checked={on(s)}
              data-nav="cell"
              className={`${styles.stickerChip} ${on(s) ? styles.stampOn : ""}`}
              onFocus={() => setFocused("stamp")}
              onClick={() => pick(s)}
            >
              {s}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** A group's menu: search over every tool, the Recent list, then the group's tools by section. */
function ToolFlyout({
  group,
  label,
  keymap,
  anchor,
  ignore,
  onClose,
}: {
  group: GroupId;
  label: string;
  keymap: ResolvedKeymap;
  anchor: RefObject<HTMLButtonElement | null>;
  ignore: RefObject<HTMLButtonElement | null>;
  onClose: (refocus: boolean) => void;
}) {
  const { tool, prefs } = useDrawings();
  const [query, setQuery] = useState("");
  const sections = sectionsOf(group);
  const results = searchTools(query);
  const recent = prefs.recent.map((id) => toolDef(id));
  const fallback = isDrawingTool(tool) && toolDef(tool).group === group ? toolDef(tool) : sections[0].tools[0];
  const stampMatches = query.trim() !== "" && (STAMP_SETS.some((s) => s.items.some((i) => i.name.toLowerCase().includes(query.trim().toLowerCase()))) || STICKERS.some((s) => s.toLowerCase().includes(query.trim().toLowerCase())));

  return (
    <FlyoutShell
      label={label}
      anchor={anchor}
      ignore={ignore}
      onClose={onClose}
      search={{ value: query, onChange: setQuery, placeholder: "Search all drawing tools" }}
      help={(focused) => {
        const t = focused && focused !== "stamp" ? (results.find((r) => r.id === focused) ?? recent.find((r) => r.id === focused) ?? sections.flatMap((s) => s.tools).find((r) => r.id === focused)) : null;
        if (focused === "stamp") return toolDef("stamp").help;
        return (t ?? fallback).help;
      }}
    >
      {(close, setFocused) =>
        query.trim() ? (
          results.length || stampMatches ? (
            <>
              {results.length > 0 && (
                <MenuSection title={`${results.length} tool${results.length === 1 ? "" : "s"}`}>
                  {results.map((t) => (
                    <ToolRow key={t.id} t={t} keymap={keymap} setFocused={setFocused} close={close} />
                  ))}
                </MenuSection>
              )}
              {stampMatches && (
                <MenuSection title="Stamps">
                  <StampGrid setFocused={setFocused} close={close} filter={query} />
                </MenuSection>
              )}
            </>
          ) : (
            <p className={styles.menuEmpty} role="status">
              No tool matches “{query.trim()}”. Try a shorter word, such as “fib”, “line” or “range”.
            </p>
          )
        ) : (
          <>
            {recent.length > 0 && (
              <MenuSection title="Recent">
                {recent.map((t) => (
                  <ToolRow key={`recent-${t.id}`} t={t} keymap={keymap} setFocused={setFocused} close={close} />
                ))}
              </MenuSection>
            )}
            {sections.map((s) => (
              <MenuSection key={s.title} title={s.title}>
                {s.tools.map((t) => (
                  <ToolRow key={t.id} t={t} keymap={keymap} setFocused={setFocused} close={close} />
                ))}
                {s.tools.some((t) => t.id === "stamp") && <StampGrid setFocused={setFocused} close={close} />}
              </MenuSection>
            ))}
          </>
        )
      }
    </FlyoutShell>
  );
}
