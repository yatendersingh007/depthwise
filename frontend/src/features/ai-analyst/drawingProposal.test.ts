import { describe, expect, it } from "vitest";
import { normalizeDrawing } from "@/features/drawings/model";
import { addDrawings, clearGhost, drawingsFor, getDrawingsState, removeDrawings, showGhost, undo } from "@/features/drawings/store";
import { AI_DRAWING_COLOR, pricesOf, proposalDrawings } from "./drawingProposal";
import { isProposal, type DrawingProposal } from "./spec";

const T = 1_700_000_000;

const proposal: DrawingProposal = {
  symbol: "AITESTUSDT",
  title: "Key levels",
  drawings: [
    { kind: "hline", points: [{ time: T, price: 105_000 }], label: "Support" },
    { kind: "trend", points: [{ time: T, price: 100_000 }, { time: T + 3600, price: 104_000 }] },
    { kind: "rect", points: [{ time: T, price: 101_000 }, { time: T + 7200, price: 99_000 }], label: "Demand" },
  ],
};

describe("AI drawing proposals (ai-15)", () => {
  it("accepts well-formed proposals and rejects malformed ones", () => {
    expect(isProposal({ kind: "drawings", data: proposal })).toBe(true);
    expect(isProposal({ kind: "drawings", data: { ...proposal, drawings: [] } })).toBe(false);
    expect(isProposal({ kind: "drawings", data: { ...proposal, drawings: [{ kind: "trend", points: [{ time: T, price: 1 }] }] } })).toBe(false);
    expect(isProposal({ kind: "drawings", data: { ...proposal, drawings: [{ kind: "gann", points: [{ time: T, price: 1 }] }] } })).toBe(false);
    expect(isProposal({ kind: "drawings", data: { ...proposal, drawings: [{ kind: "hline", points: [{ time: T, price: -1 }] }] } })).toBe(false);
  });

  it("maps proposals onto drawing tools, tagged AI, with labels as text", () => {
    const list = proposalDrawings(proposal, "p1");
    expect(list.map((d) => d.type)).toEqual(["hline", "trend", "rect"]);
    expect(list.every((d) => d.source === "ai" && d.color === AI_DRAWING_COLOR)).toBe(true);
    expect(list[0].text).toBe("Support");
    expect(list[1].text).toBeUndefined();
    expect(list.map((d) => d.id)).toEqual(["p1-0", "p1-1", "p1-2"]);
    expect(pricesOf(proposal.drawings[2])).toEqual([99_000, 101_000]);
    // The tag survives storage.
    expect(normalizeDrawing(JSON.parse(JSON.stringify(list[0])))?.source).toBe("ai");
    expect(normalizeDrawing({ ...list[0], source: "someone" })?.source).toBeUndefined();
  });

  it("previews without saving or adding undo steps, applies as one undoable step, and can be removed", () => {
    const { symbol } = proposal;
    const before = getDrawingsState().past.length;

    showGhost(symbol, "p1", proposalDrawings(proposal, "p1"));
    expect(getDrawingsState().ghost?.drawings).toHaveLength(3);
    expect(drawingsFor(symbol)).toHaveLength(0);
    expect(getDrawingsState().past.length).toBe(before);
    clearGhost("other"); // another card's key leaves this preview alone
    expect(getDrawingsState().ghost).not.toBeNull();
    clearGhost("p1");
    expect(getDrawingsState().ghost).toBeNull();

    const ids = addDrawings(symbol, proposalDrawings(proposal, "p1"));
    expect(drawingsFor(symbol).map((d) => d.id)).toEqual(ids);
    expect(new Set(ids).size).toBe(3);
    expect(getDrawingsState().past.length).toBe(before + 1);
    undo();
    expect(drawingsFor(symbol)).toHaveLength(0);

    // Applying again after the undo gives fresh ids; removing them is one more undoable step.
    const again = addDrawings(symbol, proposalDrawings(proposal, "p1"));
    expect(again.some((id) => ids.includes(id))).toBe(false);
    expect(removeDrawings(symbol, again.slice(0, 2))).toBe(2);
    expect(drawingsFor(symbol)).toHaveLength(1);
    undo();
    expect(drawingsFor(symbol)).toHaveLength(3);
  });
});
