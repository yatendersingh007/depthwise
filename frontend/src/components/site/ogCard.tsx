import { ImageResponse } from "next/og";
import { SITE } from "@/lib/site";

export const OG_SIZE = { width: 1200, height: 630 } as const;

/**
 * The share card of a public page: dark background, the page's name and a short line, the wordmark.
 * Same colours as the app (the design is final). Never a price: a card is cached by every network it is shared on.
 */
export function ogCard(title: string, line: string) {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: 72,
          background: "#06070F",
          color: "#E9ECF8",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ display: "flex", fontSize: 38, fontWeight: 700, color: "#9AA3C7" }}>{SITE.name}</div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ display: "flex", fontSize: 84, fontWeight: 700, lineHeight: 1.1 }}>{title}</div>
          <div style={{ display: "flex", marginTop: 20, fontSize: 38, color: "#9AA3C7" }}>{line}</div>
        </div>
        <div style={{ display: "flex", height: 8, width: 360, borderRadius: 4, background: "linear-gradient(90deg, #A78BFA, #67D4FF)" }} />
      </div>
    ),
    { ...OG_SIZE },
  );
}
