import { AI_PANEL_KEY, AI_RANGE_KEY } from "../ai-analyst/keys";
import type { DrawingType } from "./model";
import { ALERT_KEY, TOOLS, shortcutLabel, type Binding } from "./tools";

/**
 * The drawing keymap: single keys (optionally with Shift) that act on the
 * focused chart and pause while you type or work in a panel. Every key can be
 * rebound from the shortcuts sheet; the overrides live in the drawing prefs
 * (store.ts), so they sync with the rest of the settings.
 */

/** A key the drawing controller runs: arm a tool or run a canvas action. */
export type DrawingKeyAction = DrawingType | CanvasKeyAction;

/** Canvas keys: snap strength, sticky tool, hide everything, the eraser. */
export type CanvasKeyAction = "snap" | "sticky" | "hideAll" | "eraser";

/** Chart keys run by other features (the indicator picker, Rewind, the date bar) that share this keymap. */
export type ChartKeyAction = "indicators" | "rewindBack" | "rewindStep" | "rewindPlay" | "rewindSlower" | "rewindFaster" | "goTo" | "viewBack";

/** Something a key can do. */
export type KeyAction = DrawingKeyAction | ChartKeyAction;

/** Overrides of the default keymap; null means the user cleared that key. */
export type Keymap = Partial<Record<KeyAction, Binding | null>>;

export type ResolvedKeymap = Record<KeyAction, Binding | null>;

export const CANVAS_ACTIONS: readonly { id: CanvasKeyAction; label: string; key: Binding }[] = [
  { id: "snap", label: "Snap: Off, Soft, Hard in turn", key: { code: "KeyG" } },
  { id: "sticky", label: "Sticky tool on or off (keep the tool after each drawing)", key: { code: "KeyS" } },
  { id: "hideAll", label: "Hide or show everything on the canvas", key: { code: "KeyO", shift: true } },
  { id: "eraser", label: "Eraser: click drawings to remove them", key: { code: "KeyE", shift: true } },
];

/** Chart keys handled outside the drawing controller. Defaults are our own picks, rebindable like the rest. */
export const CHART_ACTIONS: readonly { id: ChartKeyAction; label: string; key: Binding }[] = [
  { id: "indicators", label: "Open the indicator picker", key: { code: "KeyI", shift: true } },
  { id: "rewindBack", label: "Rewind: one bar back", key: { code: "Comma" } },
  { id: "rewindStep", label: "Rewind: one bar forward", key: { code: "Period" } },
  { id: "rewindPlay", label: "Rewind: play or pause", key: { code: "KeyK" } },
  { id: "rewindSlower", label: "Rewind: slower", key: { code: "Comma", shift: true } },
  { id: "rewindFaster", label: "Rewind: faster", key: { code: "Period", shift: true } },
  { id: "goTo", label: "Go to a date, an offset such as -3d, or a from–to range", key: { code: "KeyJ" } },
  { id: "viewBack", label: "Back to the view before the last range, jump or timeframe change", key: { code: "KeyU" } },
];

/** Fixed chords listed in the sheet's Chart section (not rebindable). */
const CHART_CHORDS: readonly ShortcutRow[] = [{ keys: "Ctrl+S", label: "Save the layout now" }];

const CHART_ACTION_IDS: readonly string[] = CHART_ACTIONS.map((a) => a.id);

/** True for keys the drawing controller runs itself; the rest belong to other features. */
export const isDrawingAction = (a: KeyAction): a is DrawingKeyAction => !CHART_ACTION_IDS.includes(a);

/** Tools with their own row in the keymap: every rail tool (the planner's short side shares the planner's key). */
export const KEYMAP_TOOLS = TOOLS.filter((t) => !t.hidden);

const ACTIONS: readonly KeyAction[] = [...KEYMAP_TOOLS.map((t) => t.id), ...CANVAS_ACTIONS.map((a) => a.id), ...CHART_ACTIONS.map((a) => a.id)];

export const DEFAULT_KEYMAP: ResolvedKeymap = Object.fromEntries([
  ...KEYMAP_TOOLS.map((t) => [t.id, t.key ?? null]),
  ...CANVAS_ACTIONS.map((a) => [a.id, a.key]),
  ...CHART_ACTIONS.map((a) => [a.id, a.key]),
]) as ResolvedKeymap;

export const isKeyAction = (v: string): v is KeyAction => (ACTIONS as readonly string[]).includes(v);

/** Keys a binding may use: letters, digits and a few punctuation keys. Esc, Delete, Enter, arrows, / and ? stay fixed. */
export const bindableCode = (code: string) => /^(Key[A-Z]|Digit[0-9]|Minus|Equal|BracketLeft|BracketRight|Semicolon|Quote|Comma|Period|Backquote)$/.test(code);

export const sameBinding = (a: Binding | null | undefined, b: Binding | null | undefined) => !!a && !!b && a.code === b.code && !!a.shift === !!b.shift && !!a.alt === !!b.alt;

/** The defaults with the user's overrides applied. */
export function resolveKeymap(overrides: Keymap = {}): ResolvedKeymap {
  const out = { ...DEFAULT_KEYMAP };
  for (const a of ACTIONS) if (a in overrides) out[a] = overrides[a] ?? null;
  return out;
}

/** The action bound to a key press, if any. Keys with Ctrl, Cmd or Alt never match: those chords stay with the app and the browser. */
export function actionFor(e: { code: string; shiftKey: boolean; altKey: boolean; ctrlKey: boolean; metaKey: boolean; repeat?: boolean }, keymap: ResolvedKeymap): KeyAction | null {
  if (e.altKey || e.ctrlKey || e.metaKey || e.repeat || !bindableCode(e.code)) return null;
  const press: Binding = { code: e.code, ...(e.shiftKey ? { shift: true } : {}) };
  return ACTIONS.find((a) => sameBinding(keymap[a], press)) ?? null;
}

/**
 * Binds `action` to `binding` (null clears it). Another action holding the
 * same key loses it, so a key never does two things; `moved` names it.
 */
export function rebind(overrides: Keymap, action: KeyAction, binding: Binding | null): { keymap: Keymap; moved: KeyAction | null } {
  const current = resolveKeymap(overrides);
  const next: Keymap = { ...overrides };
  let moved: KeyAction | null = null;
  if (binding) {
    for (const a of ACTIONS) {
      if (a !== action && sameBinding(current[a], binding)) {
        next[a] = null;
        moved = a;
      }
    }
  }
  next[action] = binding ? { code: binding.code, ...(binding.shift ? { shift: true } : {}) } : null;
  // Drop overrides that match the default, so the stored value stays small.
  for (const a of ACTIONS) {
    if (!(a in next)) continue;
    const v = next[a] ?? null;
    if ((v === null && DEFAULT_KEYMAP[a] === null) || sameBinding(v, DEFAULT_KEYMAP[a])) delete next[a];
  }
  return { keymap: next, moved };
}

/** Validates stored overrides; drops unknown actions, odd keys and duplicates. */
export function normalizeKeymap(raw: unknown): Keymap {
  if (typeof raw !== "object" || raw === null) return {};
  const out: Keymap = {};
  for (const [a, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!isKeyAction(a)) continue;
    if (v === null) out[a] = null;
    else if (typeof v === "object" && typeof (v as Binding).code === "string" && bindableCode((v as Binding).code)) {
      out[a] = { code: (v as Binding).code, ...((v as Binding).shift === true ? { shift: true } : {}) };
    }
  }
  // A key bound twice (hand-edited storage) keeps its first action only.
  const seen: Binding[] = [];
  const resolved = resolveKeymap(out);
  for (const a of ACTIONS) {
    const b = resolved[a];
    if (!b) continue;
    if (seen.some((s) => sameBinding(s, b))) out[a] = null;
    else seen.push(b);
  }
  return out;
}

/** Name of an action for the sheet and notices. */
export function actionLabel(a: KeyAction): string {
  return KEYMAP_TOOLS.find((t) => t.id === a)?.label ?? CANVAS_ACTIONS.find((c) => c.id === a)?.label ?? CHART_ACTIONS.find((c) => c.id === a)?.label ?? a;
}

/** One row of the keyboard shortcuts sheet. `action` is set on rows that can be rebound. */
export interface ShortcutRow {
  keys: string;
  label: string;
  action?: KeyAction;
}

export interface ShortcutSection {
  title: string;
  rows: ShortcutRow[];
}

/** Overlay id of the keyboard shortcuts sheet. */
export const SHORTCUTS_OVERLAY_ID = "keyboard-shortcuts";

/** Opens the shortcuts sheet (Shift+/ on most layouts). */
export const SHORTCUTS_KEY = "?";

/** Every chart shortcut, grouped for the sheet. Built from the live keymap so the list can't drift. */
export function shortcutSections(keymap: ResolvedKeymap = DEFAULT_KEYMAP): ShortcutSection[] {
  return [
    {
      title: "Drawing tools",
      rows: KEYMAP_TOOLS.map((t) => ({ keys: shortcutLabel(keymap[t.id]), label: t.label, action: t.id })),
    },
    {
      title: "Canvas",
      rows: [
        ...CANVAS_ACTIONS.map((a) => ({ keys: shortcutLabel(keymap[a.id]), label: a.label, action: a.id })),
        { keys: "Shift+click", label: "Measure from the clicked point (with the cursor tool)" },
        { keys: "Ctrl (hold)", label: "Flip snap while placing a point" },
        { keys: "Esc", label: "Back to the cursor, or cancel a placement" },
        { keys: "Enter (rail)", label: "On a rail tool group: open its menu (search, Recent, every tool)" },
        { keys: "Ctrl+Z", label: "Undo" },
        { keys: "Ctrl+Y", label: "Redo" },
        { keys: "Delete", label: "Remove the selected drawing" },
        { keys: "Ctrl+D", label: "Clone the selected drawing" },
        { keys: "Arrows", label: "Nudge the selected drawing (Shift for 10 steps)" },
      ],
    },
    {
      title: "Chart",
      rows: [...CHART_ACTIONS.map((a) => ({ keys: shortcutLabel(keymap[a.id]), label: a.label, action: a.id })), ...CHART_CHORDS],
    },
    {
      title: "Alerts",
      rows: [
        { keys: shortcutLabel(ALERT_KEY), label: "New alert at the crosshair price (last price when the pointer is off the chart)" },
        { keys: "Shift+F10", label: "Chart menu with Alert at price, at the crosshair or last price" },
        { keys: "Right-click", label: "Chart or price scale: Alert at the price under the pointer" },
        { keys: "Enter", label: "With the alert tool armed: new alert at the last price" },
      ],
    },
    {
      title: "AI analyst",
      rows: [
        {
          keys: AI_PANEL_KEY.label,
          label: "Go to the analyst's message box, or back to the chart. Inside the panel, Esc closes the history, stops an answer, clears the range, then returns to the chart",
        },
        { keys: AI_RANGE_KEY.label, label: "Explain selection: pick bars on the chart to ask about" },
      ],
    },
    { title: "Help", rows: [{ keys: SHORTCUTS_KEY, label: "Show this list" }] },
  ];
}
