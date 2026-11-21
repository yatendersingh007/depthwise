import type { ReactNode } from "react";

/** Feature icons in the shell's style (24px grid, 1.7 stroke, round caps); see components/shell/Icon. */
const PATHS = {
  range: (
    <>
      <path d="M5 4v16M19 4v16" />
      <path d="M8.5 12h7M8.5 12l2-2M8.5 12l2 2M15.5 12l-2-2M15.5 12l-2 2" />
    </>
  ),
  send: <path d="M4.5 12 19.5 5l-4.2 14-3.6-5.6zM11.7 13.4 19.5 5" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="2" />,
  trash: <path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12" />,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  copy: (
    <>
      <rect x="8" y="8" width="11" height="11" rx="2.5" />
      <path d="M16 8V6.5A1.5 1.5 0 0 0 14.5 5h-8A1.5 1.5 0 0 0 5 6.5v8A1.5 1.5 0 0 0 6.5 16H8" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export function AiIcon({ name, size = 18 }: { name: keyof typeof PATHS; size?: number }) {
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
