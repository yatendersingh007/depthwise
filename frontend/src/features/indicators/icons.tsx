import type { ReactNode } from "react";

/** Indicator-feature glyphs on the shell's icon grid (24px, 1.7 stroke, round caps). */
const PATHS = {
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.4 3.2M6.4 7.4C3.9 9.1 2.5 12 2.5 12S6 18.5 12 18.5c1.7 0 3.2-.5 4.4-1.2" />
      <path d="M4 4l16 16M10 10a2.8 2.8 0 0 0 4 4" />
    </>
  ),
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" />
    </>
  ),
  trash: <path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.9 12.2h9.2L17.5 7M10.2 10.5v5.5M13.8 10.5v5.5" />,
  star: <path d="m12 3.5 2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z" />,
  plus: <path d="M12 5v14M5 12h14" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </>
  ),
  anchor: (
    <>
      <circle cx="12" cy="5.5" r="2" />
      <path d="M12 7.5v13M8 11h8M4.5 13.5a7.5 7.5 0 0 0 15 0" />
    </>
  ),
  layers: <path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8zM3.5 12l8.5 4.5 8.5-4.5M3.5 16l8.5 4.5 8.5-4.5" />,
  chevron: <path d="m6 9 6 6 6-6" />,
  /** Counter-clockwise arrow: restore defaults. */
  reset: <path d="M5 9.5A7.5 7.5 0 1 1 4.6 14M5 4.5v5h5" />,
  /** Three stacked bars: the legend row's overflow menu. */
  more: <path d="M7 7.5h10M7 12h10M7 16.5h10" />,
  /** Pane headers: move the pane up / down. */
  paneUp: <path d="M12 18.5v-12M7 11l5-5 5 5" />,
  paneDown: <path d="M12 5.5v12M7 13l5 5 5-5" />,
  /** Collapse a pane to its header strip; expand it again. */
  paneCollapse: <path d="M5 8.5h14M8 13.5l4 3.5 4-3.5" />,
  paneExpand: <path d="M5 16.5h14M8 11.5l4-3.5 4 3.5" />,
  /** Maximize a pane over the others; restore the split. */
  paneMax: <path d="M5 9V5h4M15 5h4v4M19 15v4h-4M9 19H5v-4" />,
  paneRestore: <path d="M9 5v4H5M19 9h-4V5M15 19v-4h4M5 15h4v4" />,
  /** Undo / redo the last indicator change. */
  undo: <path d="M9 7.5 5 11.5l4 4M5.5 11.5H15a4 4 0 0 1 0 8h-2" />,
  redo: <path d="m15 7.5 4 4-4 4M18.5 11.5H9a4 4 0 0 0 0 8h2" />,
} satisfies Record<string, ReactNode>;

export type GlyphName = keyof typeof PATHS;

export function Glyph({ name, size = 16, filled = false }: { name: GlyphName; size?: number; filled?: boolean }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {PATHS[name]}
    </svg>
  );
}
