"use client";

import { useCallback, useEffect, useRef } from "react";
import type { ChartConfig } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { activeLayout, gridCount, propagateLinks, updateLayout, type LinkGroup, type SavedLayout } from "./model";
import { getLayouts, initLayouts, setLayouts, useLayouts } from "./store";

const AUTOSAVE_MS = 600;
const sameCharts = (a: readonly ChartConfig[], b: readonly ChartConfig[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Keeps the saved layouts and the page's chart grid in step: the active layout
 * follows grid edits (auto-save), switching applies a layout, and symbol /
 * interval changes spread through link groups. Mount once (the top-bar menu).
 */
export function useLayoutsBridge() {
  const ws = useWorkspace();
  const layouts = useLayouts();
  const grid = ws.grid;
  const prevCharts = useRef<readonly ChartConfig[] | null>(null);
  /** Set while a saved layout is being applied, so its cells don't count as linked edits. */
  const applying = useRef(false);
  const gridRef = useRef(grid);
  gridRef.current = grid;

  // The workspace object changes often; only these fields matter here.
  const gridLayout = grid?.layout;
  const charts = grid?.charts;

  useEffect(() => {
    const g = gridRef.current;
    if (g && !getLayouts()) initLayouts(g.layout, g.charts);
  }, [charts]);

  const saveNow = useCallback(() => {
    const g = gridRef.current;
    const s = getLayouts();
    if (!g || !s) return;
    const a = activeLayout(s);
    if (a.grid === g.layout && sameCharts(a.charts, g.charts)) return;
    setLayouts((st) => updateLayout(st, a.id, { grid: g.layout, charts: g.charts.map((c) => ({ ...c })) }, Date.now()));
  }, []);

  // Auto-save grid edits into the active layout.
  const activeId = layouts?.activeId;
  useEffect(() => {
    if (!charts || !activeId) return;
    const t = window.setTimeout(saveNow, AUTOSAVE_MS);
    return () => window.clearTimeout(t);
  }, [gridLayout, charts, activeId, saveNow]);

  // Spread symbol / interval edits through link groups.
  const { updateCharts } = ws;
  useEffect(() => {
    const g = gridRef.current;
    if (!g || !charts) return;
    const before = prevCharts.current;
    prevCharts.current = charts;
    if (!before || applying.current) {
      applying.current = false;
      return;
    }
    const s = getLayouts();
    if (!s) return;
    const a = activeLayout(s);
    const next = propagateLinks(before, charts, a.links, a.sync, gridCount(g.layout), g.focus);
    if (next) updateCharts(() => next);
  }, [charts, updateCharts]);

  const apply = useCallback(
    (layout: SavedLayout) => {
      applying.current = true;
      ws.setGrid({ layout: layout.grid, charts: layout.charts, focus: 0 });
    },
    [ws],
  );

  /** Saves pending edits to the current layout, then shows `id`. */
  const switchTo = useCallback(
    (id: string) => {
      const s = getLayouts();
      const target = s?.items.find((l) => l.id === id);
      if (!s || !target || id === s.activeId) return;
      saveNow();
      setLayouts((st) => ({ ...st, activeId: id }));
      apply(target);
    },
    [apply, saveNow],
  );

  return { layouts, grid, saveNow, switchTo, apply };
}

/**
 * Puts a cell in a link group (or none). Joining a group adopts the group's
 * symbol / interval, when those are synced.
 */
export function useSetLink() {
  const ws = useWorkspace();
  return useCallback(
    (cell: number, group: LinkGroup | null) => {
      const s = getLayouts();
      if (!s) return;
      const a = activeLayout(s);
      const links = a.links.slice();
      links[cell] = group;
      setLayouts((st) => updateLayout(st, a.id, { links }, Date.now()));
      const count = ws.grid ? gridCount(ws.grid.layout) : 0;
      const peer = group == null ? -1 : links.findIndex((g, i) => i !== cell && i < count && g === group);
      if (peer < 0 || (!a.sync.symbol && !a.sync.interval)) return;
      ws.updateCharts((cs) =>
        cs.map((c, i) =>
          i === cell ? { ...c, ...(a.sync.symbol ? { symbol: cs[peer].symbol } : {}), ...(a.sync.interval ? { interval: cs[peer].interval } : {}) } : c,
        ),
      );
    },
    [ws],
  );
}
