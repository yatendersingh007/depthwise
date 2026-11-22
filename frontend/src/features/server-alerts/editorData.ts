import { intervalLabel } from "@/lib/types";
import type { LocalAlert } from "./local";
import type { AlertInput, ServerAlert } from "./types";

/** Overlay id of the full alert editor sheet (registered in ./index.tsx). */
export const EDITOR_OVERLAY_ID = "server-alert-editor";

/** What `openOverlay(EDITOR_OVERLAY_ID, data)` takes: an alert to edit, or a draft for a new one. */
export interface EditorData {
  alert?: ServerAlert;
  /** A device alert to edit (signed out). */
  local?: LocalAlert;
  draft?: AlertInput;
  /** Current price, to prefill new price conditions and the message preview. */
  price?: number | null;
  /** Sheet title (read by OverlayHost), e.g. "New alert · BTCUSDT · 1h". */
  overlayTitle?: string;
}

/** The editor sheet's title for a new or existing alert. */
export const editorTitle = (a: Pick<AlertInput, "symbol" | "interval">, editing: boolean) =>
  `${editing ? "Edit alert" : "New alert"} · ${a.symbol} · ${intervalLabel(a.interval)}`;
