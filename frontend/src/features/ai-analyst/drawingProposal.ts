import type { Drawing, DrawingType } from "@/features/drawings/model";
import type { DrawingKind, DrawingProposal, ProposedDrawing } from "./spec";

/**
 * Turns an AI drawing proposal into drawings for the drawings store: the analyst's kinds map onto
 * the drawing tools, each drawing carries its label as text, a data-palette color and the "ai" tag.
 * Pure, so the preview and the applied drawings are the same objects in tests.
 */

const TYPE_OF: Record<DrawingKind, DrawingType> = { hline: "hline", trend: "trend", ray: "ray", rect: "rect", priceRange: "priceRange" };

/** Color of analyst drawings: one theme-following data color, so they read as one set. */
export const AI_DRAWING_COLOR = "data-4";

/** Human name of a proposed drawing kind (card rows). */
export const KIND_LABELS: Record<DrawingKind, string> = {
  hline: "Level",
  trend: "Trend line",
  ray: "Ray",
  rect: "Zone",
  priceRange: "Price range",
};

export function toDrawing(p: ProposedDrawing, id: string): Drawing {
  const d: Drawing = {
    id,
    type: TYPE_OF[p.kind],
    points: p.points.map((a) => ({ time: a.time, price: a.price })),
    color: AI_DRAWING_COLOR,
    source: "ai",
  };
  if (p.label) d.text = p.label.slice(0, 40);
  if (p.kind === "rect") d.fill = 0.12;
  return d;
}

/** Every drawing of a proposal; ids are stable per proposal (`key`) so a preview repaints in place. */
export function proposalDrawings(p: DrawingProposal, key: string): Drawing[] {
  return p.drawings.map((d, i) => toDrawing(d, `${key}-${i}`));
}

/** The prices a proposed drawing marks, low to high (card rows). */
export const pricesOf = (p: ProposedDrawing) => [...new Set(p.points.map((a) => a.price))].sort((a, b) => a - b);
