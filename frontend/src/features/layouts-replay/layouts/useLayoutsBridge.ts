"use client";

import { useCallback, useEffect, useRef } from "react";
import type { ChartConfig, Layout } from "@/lib/types";
import { useWorkspace } from "@/lib/workspace";
import { activeLayout, gridCount, layoutDirty, linksForNewGrid, propagateLinks, updateLayout, type LinkGroup, type SavedLayout } from "./model";
import { getLayouts, initLayouts, setLayouts, useLayouts } from "./store";
import { track } from "@/lib/track";

const AUTOSAVE_MS = 600;

/** Ctrl+S (Cmd+S on a Mac) with no other modifier. */
export const isSaveChord = (e: { code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === "KeyS";

/**
 * Keeps the saved layouts and the page's chart grid in step: the active layout
 * follows grid edits (auto-save, or on Ctrl+S when auto-save is off), switching
 * applies a layout, symbol / interval changes spread through link groups, and a
 * single chart that grows into a grid starts with its charts linked. Mount once
 * (the top-bar menu).
 */
export function useLayoutsBridge() {
  const ws = useWorkspace();
  const layouts = useLayouts();
  const grid = ws.grid;
  const prevCharts = useRef<readonly ChartConfig[] | null>(null);
  const prevGrid = useRef<Layout | null>(null);
  /** Set while a saved layout is being applied, so its cells don't count as linked edits. */
  const applying = useRef(false);
  /** Same, for the grid shape (a saved layout's grid is not a "new grid"). */
  const applyingGrid = useRef(false);
  const gridRef = useRef(grid);
  gridRef.current = grid;
  const { notify } = ws;

  // The workspace object changes often; only these fields matter here.
  const gridLayout = grid?.layout;
  const charts = grid?.charts;

  useEffect(() => {
    const g = gridRef.current;
    if (g && !getLayouts()) initLayouts(g.layout, g.charts);
  }, [charts]);

  /** Writes the grid on screen into the active layout. Returns false when there was nothing to save. */
  const saveNow = useCallback(() => {
    const g = gridRef.current;
    const s = getLayouts();
    if (!g || !s) return false;
    const a = activeLayout(s);
    if (!layoutDirty(a, g.layout, g.charts)) return false;
    setLayouts((st) => updateLayout(st, a.id, { grid: g.layout, charts: g.charts.map((c) => ({ ...c })) }, Date.now()));
    return true;
  }, []);

  // Auto-save grid edits into the active layout.
  const activeId = layouts?.activeId;
  const autosave = layouts?.autosave !== false;
  useEffect(() => {
    if (!charts || !activeId || !autosave) return;
    const t = window.setTimeout(saveNow, AUTOSAVE_MS);
    return () => window.clearTimeout(t);
  }, [gridLayout, charts, activeId, autosave, saveNow]);

  // Ctrl+S saves the layout now (and keeps the browser's "save page" dialog away).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isSaveChord(e)) return;
      e.preventDefault();
      const s = getLayouts();
      if (!s) return;
      const name = activeLayout(s).name;
      const saved = saveNow();
      if (saved) track("layout_saved");
      notify({ kind: "fill", title: saved ? "Layout saved" : "Layout up to date", body: saved ? `“${name}” holds the charts on screen.` : `“${name}” has no unsaved changes.` });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saveNow, notify]);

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

  // A single chart that becomes a grid starts with every chart linked (crosshair and range shared).
  useEffect(() => {
    if (!gridLayout) return;
    const before = prevGrid.current;
    prevGrid.current = gridLayout;
    if (!before || before === gridLayout || applyingGrid.current) {
      applyingGrid.current = false;
      return;
    }
    const s = getLayouts();
    if (!s) return;
    const a = activeLayout(s);
    const links = linksForNewGrid(before, gridLayout, a.links, a.sync);
    if (links) setLayouts((st) => updateLayout(st, a.id, { links }, Date.now()));
  }, [gridLayout]);

  const apply = useCallback(
    (layout: SavedLayout) => {
      applying.current = true;
      applyingGrid.current = layout.grid !== gridRef.current?.layout;
      ws.setGrid({ layout: layout.grid, charts: layout.charts, focus: 0 });
    },
    [ws],
  );

  /**
   * Shows layout `id`. Pending edits go into the current layout first; with auto-save off the user
   * is asked whether to keep them.
   */
  const switchTo = useCallback(
    (id: string) => {
      const s = getLayouts();
      const target = s?.items.find((l) => l.id === id);
      if (!s || !target || id === s.activeId) return;
      const g = gridRef.current;
      const current = activeLayout(s);
      const dirty = !!g && layoutDirty(current, g.layout, g.charts);
      if (dirty && (s.autosave || window.confirm(`Save your changes to “${current.name}” before switching?`))) saveNow();
      setLayouts((st) => ({ ...st, activeId: id }));
      apply(target);
    },
    [apply, saveNow],
  );

  const dirty = !!(layouts && grid && layoutDirty(activeLayout(layouts), grid.layout, grid.charts));

  return { layouts, grid, saveNow, switchTo, apply, dirty };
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
