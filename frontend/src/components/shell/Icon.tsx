import type { ReactNode } from "react";

/** 24x24 stroke icons used by the shell. Features may use these or pass their own SVG of the same style. */
const PATHS = {
  chart: (
    <>
      <path d="M8 4v3M8 15v5M16 6v2M16 17v3" />
      <rect x="6" y="7" width="4" height="8" rx="1.2" />
      <rect x="14" y="8" width="4" height="9" rx="1.2" />
    </>
  ),
  /** The AI analyst: a candle with a pointer, i.e. "ask about this bar". */
  analyst: (
    <>
      <path d="M8 3.5v3M8 15.5v4" />
      <rect x="5.5" y="6.5" width="5" height="9" rx="1.2" />
      <path d="M13.5 11.5 20 14l-2.8 1.1-1.1 2.9z" />
      <path d="m17.2 15.1 2.4 2.4" />
    </>
  ),
  list: <path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" />,
  bell: (
    <>
      <path d="M6 16v-5a6 6 0 1 1 12 0v5l2 2H4z" />
      <path d="M10 21a2 2 0 0 0 4 0" />
    </>
  ),
  book: <path d="M4 6h7M4 10h5M4 14h8M13 6h7M15 10h5M12 14h8M4 19h16" />,
  flask: (
    <>
      <path d="M9 3h6M10 3v6l-5.5 9.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3" />
      <path d="M7.5 15h9" />
    </>
  ),
  wallet: (
    <>
      <rect x="3" y="6" width="18" height="14" rx="3" />
      <path d="M3 10h18M16 15h1.5M6 6l9-3 1.5 3" />
    </>
  ),
  panels: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="3" />
      <path d="M3 14h18" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  chevronUp: <path d="m6 15 6-6 6 6" />,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="19" cy="12" r="1.2" />
    </>
  ),
  /** Scans (screener): concentric rings with a sweep. */
  radar: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <circle cx="12" cy="12" r="4.5" />
      <path d="M12 12l5.5-5.5" />
      <circle cx="12" cy="12" r="0.6" />
    </>
  ),
  refresh: (
    <>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
      <path d="M4 4v4h4M4 13a8 8 0 0 0 14.3 4.9L20 16" />
      <path d="M20 20v-4h-4" />
    </>
  ),
  expand: <path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7" />,
  plus: <path d="M12 5v14M5 12h14" />,
  edit: <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16zM13.5 6.5l4 4" />,
  undo: <path d="M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />,
  redo: <path d="m15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m20 20-4.2-4.2" />
    </>
  ),
  /** Watchlist star, outline (not watched) and filled (watched). */
  star: <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" />,
  starFilled: <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z" fill="currentColor" />,
  /** Direction marks next to signed numbers and trends (filled, so they read at 10-12px). */
  arrowUp: <path d="M12 6.5 18.5 16h-13z" fill="currentColor" />,
  arrowDown: <path d="M12 17.5 5.5 8h13z" fill="currentColor" />,
  flat: <path d="M5 12h14" />,
  /** Column chooser: three columns. */
  columns: (
    <>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M9.2 4.5v15M14.8 4.5v15" />
    </>
  ),
  download: <path d="M12 4v11M7 10.5l5 5 5-5M5 20h14" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  /** Indicators: a smoothed line over three bars (toolbar button, picker, legend). */
  indicator: (
    <>
      <path d="M5 20v-4M10 20v-7M15 20v-5M20 20v-9" />
      <path d="M3.5 11.5c3-4.5 5.5-6 8.5-4s5.5 0 8.5-4" />
    </>
  ),
  /** Show / hide a layer. */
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
  /** Settings: three sliders. */
  sliders: <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5" />,
  /** Overflow menu trigger (three stacked bars, our own take on "more"). */
  menu: <path d="M6 7.5h12M6 12h12M6 16.5h12" />,
  /** Stacked layers: the indicator legend toggle, layer order. */
  layers: <path d="m12 3.5 8.5 4.5-8.5 4.5L3.5 8zM3.5 12l8.5 4.5 8.5-4.5M3.5 16l8.5 4.5 8.5-4.5" />,
  /** Anchored VWAP: pick a bar. */
  anchor: (
    <>
      <circle cx="12" cy="5.5" r="2" />
      <path d="M12 7.5v13M8 11h8M4.5 13.5a7.5 7.5 0 0 0 15 0" />
    </>
  ),
  /** Back to defaults (counter-clockwise arrow). */
  reset: <path d="M5 9.5A7.5 7.5 0 1 1 4.6 14M5 4.5v5h5" />,
  /** Pane headers: move the pane up / down. */
  paneUp: <path d="M12 18.5v-12M7 11l5-5 5 5" />,
  paneDown: <path d="M12 5.5v12M7 13l5 5 5-5" />,
  /** Collapse a pane to its header strip; expand it again. */
  paneCollapse: <path d="M5 8.5h14M8 13.5l4 3.5 4-3.5" />,
  paneExpand: <path d="M5 16.5h14M8 11.5l4-3.5 4 3.5" />,
  /** Maximize a pane over the others; restore the split. */
  paneMax: <path d="M5 9V5h4M15 5h4v4M19 15v4h-4M9 19H5v-4" />,
  paneRestore: <path d="M9 5v4H5M19 9h-4V5M15 19v-4h4M5 15h4v4" />,
  /** Drag handle (six dots). */
  grip: (
    <>
      <circle cx="9" cy="7" r="0.9" />
      <circle cx="15" cy="7" r="0.9" />
      <circle cx="9" cy="12" r="0.9" />
      <circle cx="15" cy="12" r="0.9" />
      <circle cx="9" cy="17" r="0.9" />
      <circle cx="15" cy="17" r="0.9" />
    </>
  ),
  /** Copy to the clipboard. */
  copy: (
    <>
      <rect x="8" y="8" width="11" height="11" rx="2.5" />
      <path d="M16 8V6.5A1.5 1.5 0 0 0 14.5 5h-8A1.5 1.5 0 0 0 5 6.5v8A1.5 1.5 0 0 0 6.5 16H8" />
    </>
  ),
  /** Answer feedback: helpful (a tick in a ring) / wrong (a cross in a ring). */
  helpful: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 12.5l2.5 2.5 4.5-5" />
    </>
  ),
  wrong: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.5 9.5l5 5M14.5 9.5l-5 5" />
    </>
  ),
  /** AI analyst: pick a time range ("Explain selection"). */
  range: (
    <>
      <path d="M5 4v16M19 4v16" />
      <path d="M8.5 12h7M8.5 12l2-2M8.5 12l2 2M15.5 12l-2-2M15.5 12l-2 2" />
    </>
  ),
  send: <path d="M4.5 12 19.5 5l-4.2 14-3.6-5.6zM11.7 13.4 19.5 5" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" />,
  /** Conversation history: a clock face. */
  history: (
    <>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9" />
      <path d="M4.5 4.5V9H9M12 8v4.5l3 1.8" />
    </>
  ),
  /** An alert on an indicator: a bell with a wave. */
  bellWave: (
    <>
      <path d="M6 16v-5a6 6 0 0 1 9-5.2M18 11v5l2 2H4" />
      <path d="M10 21a2 2 0 0 0 4 0M15.5 9.5c1-1.2 2-1.2 3 0s2 1.2 3 0" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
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
