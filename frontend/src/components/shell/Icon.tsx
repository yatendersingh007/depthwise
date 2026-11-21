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
