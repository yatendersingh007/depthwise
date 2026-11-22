import type { ReactNode } from "react";
import type { DrawingType } from "./model";
import type { GroupId } from "./tools";

/** 24px stroke icons for the drawing tools and their controls (same style as components/shell/Icon). */

const dot = (cx: number, cy: number, r = 1.8) => <circle cx={cx} cy={cy} r={r} />;

const TOOL_PATHS: Record<DrawingType, ReactNode> = {
  trend: (
    <>
      <path d="M7 17 17 7" />
      {dot(5.5, 18.5, 2)}
      {dot(18.5, 5.5, 2)}
    </>
  ),
  ray: (
    <>
      <path d="M7 17 22 4" />
      {dot(5.5, 18.5, 2)}
      {dot(13, 12, 1.6)}
    </>
  ),
  extended: (
    <>
      <path d="M2 21 22 3" />
      {dot(8, 15.6, 1.6)}
      {dot(16, 8.4, 1.6)}
    </>
  ),
  info: (
    <>
      <path d="M4 19 14 9" />
      {dot(4, 19)}
      <rect x="13" y="3" width="8" height="7" rx="1.5" />
      <path d="M15.5 5.5h3M15.5 7.5h2" />
    </>
  ),
  arrow: (
    <>
      <path d="M5 19 19 5" />
      <path d="M11 5h8v8" />
    </>
  ),
  hline: (
    <>
      <path d="M2 12h8M14 12h8" />
      <circle cx="12" cy="12" r="2" />
    </>
  ),
  hray: (
    <>
      <path d="M7 12h15" />
      <circle cx="5" cy="12" r="2" />
    </>
  ),
  vline: (
    <>
      <path d="M12 2v8M12 14v8" />
      <circle cx="12" cy="12" r="2" />
    </>
  ),
  cross: (
    <>
      <path d="M2 12h8M14 12h8M12 2v8M12 14v8" />
      <circle cx="12" cy="12" r="2" />
    </>
  ),
  channel: (
    <>
      <path d="M3 14 15 5M9 20 21 11" />
      <path d="M6 17l12-9" strokeDasharray="2 2.5" />
    </>
  ),
  pitchfork: (
    <>
      <path d="M3 12h18M7 12l14-7M7 12l14 7" />
      {dot(4, 12)}
    </>
  ),
  fib: <path d="M3 4h18M3 9h18M3 14h18M3 20h18" />,
  fibExt: (
    <>
      <path d="M3 18 8 8l4 6" strokeDasharray="2 2" />
      <path d="M12 4h9M12 9h9M12 14h9M12 19h9" />
    </>
  ),
  fibChannel: <path d="M3 9 15 3M3 14 18 6.5M3 19 21 10" />,
  fibTime: <path d="M4 3v18M7 3v18M10 3v18M14 3v18M20 3v18" />,
  gannFan: (
    <>
      <path d="M4 20 21 3M4 20l17-8M4 20 12 3M4 20h17" />
      {dot(4, 20)}
    </>
  ),
  rect: <rect x="4" y="6" width="16" height="12" rx="1" />,
  ellipse: <ellipse cx="12" cy="12" rx="9" ry="6.5" />,
  triangle: <path d="M12 4 21 19H3z" />,
  path: (
    <>
      <path d="M3 17 8 8l5 7 4-9 4 4" />
      {dot(3, 17, 1.5)}
      {dot(21, 10, 1.5)}
    </>
  ),
  brush: <path d="M4 18c3 0 3-3 6-3s2 4 5 4 3-6 1-8-6 0-6-4 3-4 5-3" />,
  highlighter: (
    <>
      <path d="m14 4 6 6-8 8H8v-4z" />
      <path d="M4 21h9" />
    </>
  ),
  text: <path d="M5 6V4h14v2M12 4v16M9 20h6" />,
  callout: (
    <>
      <path d="M4 5h16v10H11l-5 4v-4H4z" />
      <path d="M8 9h8M8 12h5" />
    </>
  ),
  priceLabel: (
    <>
      <path d="M3 12 8 7h13v10H8z" />
      <path d="M11 12h7" />
    </>
  ),
  note: (
    <>
      <path d="M5 4h14v12l-5 4H5z" />
      <path d="M14 20v-4h5M8 8h8M8 11h6" />
    </>
  ),
  /** Stamp: a rubber stamp pressing a mark. */
  stamp: (
    <>
      <path d="M9.5 11V8.5a2.5 2.5 0 1 1 5 0V11" />
      <path d="M5 14h14v3H5z" />
      <path d="M7 11h10l2 3H5z" />
      <path d="M8 20.5h8" />
    </>
  ),
  priceRange: (
    <>
      <path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4" />
      <path d="M4 4h16M4 20h16" />
    </>
  ),
  dateRange: (
    <>
      <path d="M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4" />
      <path d="M4 4v16M20 4v16" />
    </>
  ),
  measure: (
    <>
      <path d="M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4" />
      <path d="M4 12h3M17 12h3" />
    </>
  ),
  long: (
    <>
      <rect x="4" y="4" width="16" height="8" rx="1" />
      <rect x="4" y="12" width="16" height="6" rx="1" strokeDasharray="2 2" />
      <path d="m9 9 3-3 3 3" />
    </>
  ),
  short: (
    <>
      <rect x="4" y="6" width="16" height="6" rx="1" strokeDasharray="2 2" />
      <rect x="4" y="12" width="16" height="8" rx="1" />
      <path d="m9 15 3 3 3-3" />
    </>
  ),
};

const UI_PATHS = {
  cursor: <path d="M6 3l12 9-5.5 1.2L15 20l-2.6 1.1-2.6-6.6L6 18z" />,
  alert: (
    <>
      <path d="M6 16v-5a6 6 0 1 1 12 0v5l2 2H4z" />
      <path d="M10 21a2 2 0 0 0 4 0" />
    </>
  ),
  /** Snap: a point landing on a candle's high. */
  snap: (
    <>
      <path d="M8 3v4M8 17v4" />
      <rect x="5" y="7" width="6" height="10" rx="1" />
      <path d="M13 7h4" strokeDasharray="1.5 2.5" />
      <circle cx="19.5" cy="7" r="2" />
    </>
  ),
  sticky: (
    <>
      <path d="M7 17 17 7" />
      {dot(5.5, 18.5, 2)}
      <path d="M14 18.5a4.5 4.5 0 1 0 4.5-4.5" />
      <path d="m18.5 11.5 0 2.5 2.5 0" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6 6 18" />,
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  unlock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 7.5-2" />
    </>
  ),
  canvas: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
      <path d="M4 12h16" strokeDasharray="2 3" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M3 3l18 18M10.6 5.1A10.8 10.8 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-3.1 3.9M6.6 6.6C3.8 8.4 2 12 2 12s3.5 7 10 7a9.9 9.9 0 0 0 5.4-1.6" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </>
  ),
  clone: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>
  ),
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  undo: (
    <>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </>
  ),
  redo: (
    <>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9.5a5.5 5.5 0 0 0 0 11H13" />
    </>
  ),
  edit: <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />,
  caret: <path d="m9 6 6 6-6 6" />,
  /** Pointer styles: crosshair lines, a dot, a plain arrow. */
  cross: <path d="M12 3v7M12 14v7M3 12h7M14 12h7" />,
  dot: (
    <>
      <circle cx="12" cy="12" r="2.5" />
      <circle cx="12" cy="12" r="7" strokeDasharray="2 3" />
    </>
  ),
  arrow: <path d="M7 4v14l4-3.5 2.6 5.5 2.2-1-2.6-5.4H18z" />,
  /** Eraser: a tilted block wiping a line. */
  eraser: (
    <>
      <path d="m14.5 4.5 5 5-9 9H6l-2.5-2.5z" />
      <path d="m9 10 5 5M13 20h8" />
    </>
  ),
  star: <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" />,
  starFilled: <path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" fill="currentColor" />,
  /** Quick bar: a short floating strip of three tools. */
  quickBar: (
    <>
      <rect x="3" y="8" width="18" height="8" rx="4" />
      <path d="M7 12h.01M12 12h.01M17 12h.01" strokeWidth="2.6" />
    </>
  ),
  grip: <path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01" strokeWidth="2.6" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6" />
      <path d="m20 20-4.5-4.5" />
    </>
  ),
  /** Settings: three sliders (not a cog). */
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9M4 12h13M21 12h-1" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
      <circle cx="18.5" cy="12" r="1.5" />
    </>
  ),
  /** Style presets: a palette of three swatches. */
  presets: (
    <>
      <rect x="3" y="4" width="7" height="7" rx="2" />
      <rect x="14" y="4" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <path d="M14 17.5h7M17.5 14v7" />
    </>
  ),
  help: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M9.6 9.5a2.5 2.5 0 1 1 3.4 2.3c-.6.3-1 .8-1 1.5v.4M12 17h.01" />
    </>
  ),
  more: <path d="M6 12h.01M12 12h.01M18 12h.01" strokeWidth="2.6" />,
  up: <path d="m6 15 6-6 6 6" />,
  down: <path d="m6 9 6 6 6-6" />,
  layers: (
    <>
      <path d="m12 4 9 5-9 5-9-5z" />
      <path d="m3 14 9 5 9-5" />
    </>
  ),
  candles: (
    <>
      <path d="M8 3v3M8 16v4M16 5v3M16 15v4" />
      <rect x="5.5" y="6" width="5" height="10" rx="1" />
      <rect x="13.5" y="8" width="5" height="7" rx="1" />
    </>
  ),
  indicator: <path d="M3 17c3-1 4-8 7-8s3 6 6 6 3-5 5-6" />,
} satisfies Record<string, ReactNode>;

export type UiIconName = keyof typeof UI_PATHS;

function Svg({ size, children }: { size: number; children: ReactNode }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {children}
    </svg>
  );
}

/** Fixed category glyphs for the rail's group buttons (the face never changes with the last tool used). */
const GROUP_PATHS: Record<GroupId, ReactNode> = {
  lines: (
    <>
      <path d="M4 20 20 4" />
      <path d="M4 11h6M14 20h6" />
    </>
  ),
  levels: (
    <>
      <path d="M4 5h16M8 10h12M4 14.5h16M11 19h9" />
      {dot(5, 10, 1.4)}
      {dot(6, 19, 1.4)}
    </>
  ),
  shapes: (
    <>
      <rect x="3.5" y="9.5" width="10" height="10" rx="1.5" />
      <circle cx="15.5" cy="8.5" r="5" />
    </>
  ),
  notes: (
    <>
      <path d="M5 4.5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-8l-4 3.5v-3.5H5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1z" />
      <path d="M8 8.5h8M8 11.5h5" />
    </>
  ),
  planner: (
    <>
      <circle cx="12" cy="12" r="7.5" />
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
    </>
  ),
};

export const GroupIcon = ({ group, size = 18 }: { group: GroupId; size?: number }) => <Svg size={size}>{GROUP_PATHS[group]}</Svg>;

export const ToolIcon =({ tool, size = 18 }: { tool: DrawingType; size?: number }) => <Svg size={size}>{TOOL_PATHS[tool]}</Svg>;

export const UiIcon = ({ name, size = 18 }: { name: UiIconName; size?: number }) => <Svg size={size}>{UI_PATHS[name]}</Svg>;
