/** localStorage key of the chosen theme. Lives here so the server layout can import it without React hooks. */
export const THEME_KEY = "tradeview:theme";

/**
 * Inline script for <head>: applies the saved (or OS-preferred) theme before
 * first paint so a light-theme user never sees a dark flash.
 */
export const THEME_BOOT_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(THEME_KEY)});if(t!=="light"&&t!=="dark")t=matchMedia("(prefers-color-scheme: light)").matches?"light":"dark";document.documentElement.dataset.theme=t}catch(e){}`;
