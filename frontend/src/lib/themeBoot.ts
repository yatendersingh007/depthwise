/** localStorage key of the chosen theme. Lives here so the server layout can import it without React hooks. */
export const THEME_KEY = "tradeview:theme";

/** Browser-chrome color per theme; mirrors `--bg` in globals.css (used before the stylesheet is readable). */
export const THEME_COLORS = { dark: "#070a12", light: "#eef1f7" } as const;

/** Points every `<meta name="theme-color">` (Next emits one per color scheme) at `color`. */
export function applyThemeColor(color: string) {
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    m.content = color;
  });
}

/**
 * Inline script for <head>: applies the saved (or OS-preferred) theme before
 * first paint so a light-theme user never sees a dark flash, and makes the
 * browser chrome follow the in-app theme rather than the OS one.
 */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";document.documentElement.dataset.theme=t;var c=${JSON.stringify(THEME_COLORS)}[t];document.querySelectorAll('meta[name="theme-color"]').forEach(function(m){m.content=c})}catch(e){}`;
