import { ALERT_KEY, HIDE_ALL_KEY, MAGNET_KEY, TOOLS, shortcutLabel } from "./tools";

/** One row of the keyboard shortcuts sheet. */
export interface ShortcutRow {
  keys: string;
  action: string;
}

export interface ShortcutSection {
  title: string;
  rows: ShortcutRow[];
}

/** Overlay id of the keyboard shortcuts sheet. */
export const SHORTCUTS_OVERLAY_ID = "keyboard-shortcuts";

/** Opens the shortcuts sheet (Shift+/ on most layouts). */
export const SHORTCUTS_KEY = "?";

/** Every chart shortcut, grouped for the sheet. Built from the live bindings so the list can't drift. */
export function shortcutSections(): ShortcutSection[] {
  return [
    {
      title: "Alerts",
      rows: [
        { keys: shortcutLabel(ALERT_KEY), action: "New alert at the crosshair price (last price when the pointer is off the chart)" },
        { keys: "Shift+F10", action: "Chart menu with Alert at price, at the crosshair or last price" },
        { keys: "Right-click", action: "Chart or price scale: Alert at the price under the pointer" },
        { keys: "Enter", action: "With the alert tool armed: new alert at the last price" },
      ],
    },
    {
      title: "Drawing tools",
      rows: TOOLS.flatMap((t) => (t.key ? [{ keys: shortcutLabel(t.key), action: t.label }] : [])),
    },
    {
      title: "Canvas",
      rows: [
        { keys: shortcutLabel(MAGNET_KEY), action: "Magnet on or off" },
        { keys: shortcutLabel(HIDE_ALL_KEY), action: "Hide or show everything on the canvas" },
        { keys: "Esc", action: "Back to the cursor, or cancel a placement" },
        { keys: "Ctrl+Z", action: "Undo" },
        { keys: "Ctrl+Y", action: "Redo" },
        { keys: "Delete", action: "Remove the selected drawing" },
        { keys: "Ctrl+D", action: "Clone the selected drawing" },
        { keys: "Arrows", action: "Nudge the selected drawing (Shift for 10 steps)" },
      ],
    },
    { title: "Help", rows: [{ keys: SHORTCUTS_KEY, action: "Show this list" }] },
  ];
}
