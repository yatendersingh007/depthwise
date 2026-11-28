import { drawingMovable, getCanvasModes, subscribeCanvasModes, toggleHidden } from "@/lib/canvasModes";
import { uid } from "@/lib/drawings";
import type { ChartPluginContext, ChartPluginInstance } from "@/lib/registry";
import { INTERVAL_SECONDS } from "@/lib/types";
import { alertLevel } from "@/features/server-alerts/level";
import { getReplay, subscribeReplay } from "@/features/layouts-replay/replay/store";
import { cellFor, cellIndexOf, type ChartMenu } from "./cell";
import { chartKeysBlocked, logicalToX, xToLogical } from "./coords";
import { dist, logicalToTime, shiftAnchors, simplifyPath, snapPrice, timeToLogical, type Pt } from "./geometry";
import { dragHandle, type Part } from "./hit";
import { DrawingsLayer } from "./layer";
import { shownOnInterval, type Anchor, type Drawing, type DrawingType } from "./model";
import { actionFor, isDrawingAction, resolveKeymap, type DrawingKeyAction } from "./shortcuts";
import { drawingsBefore, replayCutoff, tagReplayDrawing } from "./replayCut";
import {
  cloneDrawing,
  commitDrawings,
  drawingsFor,
  getDrawingsState,
  nextSnap,
  removeDrawing,
  setPrefs,
  setTool,
  subscribeDrawings,
  withNewDefaults,
  type DrawingsState,
  type SnapMode,
} from "./store";
import { CLONE_BARS, isAlertKey, isDrawingTool, isMenuKey, isPlanner, toolDef } from "./tools";

interface Drag {
  part: Part;
  origin: Drawing;
  draft: Drawing;
  startLogical: number;
  startPrice: number;
  moved: boolean;
}

/** Press-drag farther than this places the first two points in one gesture. */
const DRAG_PX = 4;
/** Default distance from entry to stop of a new position, in px (target is 2R). */
const POSITION_RISK_PX = 40;
const POSITION_BARS = 24;
/** Soft snap reaches a bar price only within this many px of the pointer. */
const SOFT_SNAP_PX = 10;

/**
 * Chart plugin that owns drawing on one chart cell: placing, selecting,
 * dragging, keyboard edits. Paints through a DrawingsLayer on the price
 * series; selection and text editing live in the cell (see cell.ts) so the
 * React overlay can show the style bar and editor.
 */
export function mountDrawings(initial: ChartPluginContext): ChartPluginInstance {
  let ctx = initial;
  const { chart, mainSeries: series, container: el } = initial;
  const cell = cellFor(chart);
  cell.symbol = ctx.symbol;

  const step = () => INTERVAL_SECONDS[ctx.interval];
  const candles = () => ctx.candles();
  const toLogical = (time: number) => timeToLogical(candles(), step(), time);
  const toX = (time: number) => {
    const l = toLogical(time);
    return l == null ? null : logicalToX(chart, l);
  };
  const layer = new DrawingsLayer({ candles, step, toX, toLogical });
  series.attachPrimitive(layer);

  const list = () => drawingsFor(ctx.symbol);
  /** Replay cursor time on this cell (null when live): drawings anchored after it stay hidden. */
  const cutoff = () => {
    const s = getReplay();
    return s ? replayCutoff(s, cellIndexOf(el), ctx.symbol) : null;
  };
  /** The drawings this cell paints and lets you pick (and the timeframe shows); `list()` stays the full set for saving. */
  const shown = () => drawingsBefore(list(), cutoff()).filter((d) => shownOnInterval(d, ctx.interval));
  const priceAt = (y: number) => series.coordinateToPrice(y);

  // Placement and gesture state.
  let points: Anchor[] = [];
  let preview: Drawing | null = null;
  let freehand: (Pt & { a: Anchor })[] | null = null;
  let down: (Pt & { anchor: Anchor }) | null = null;
  let drag: Drag | null = null;
  let hover: string | null = null;
  let gesture = false;
  let lastPress: { id: string; at: number } | null = null;
  let lastClick: (Pt & { at: number }) | null = null;
  /** Pointer position over the price pane (the crosshair), for the alert shortcut and the keyboard menu. */
  let hoverAt: Pt | null = null;
  /** Drawings the eraser has swept over in the current press; removed together on release. */
  let erasing: Set<string> | null = null;

  /** Pointer style: crosshair lines show for the Crosshair style, and always while placing a drawing. */
  let linesShown: boolean | null = null;
  const applyPointer = (st: DrawingsState) => {
    const lines = st.prefs.cursor === "cross" || isDrawingTool(st.tool) || st.tool === "alert";
    if (lines !== linesShown) {
      linesShown = lines;
      chart.applyOptions({ crosshair: { vertLine: { visible: lines }, horzLine: { visible: lines } } });
    }
    // The Dot style paints its own dot over the price pane and hides the system pointer there.
    const dot = !lines && st.prefs.cursor === "dot" && hoverAt != null && hover == null && !drag ? hoverAt : null;
    el.style.cursor = dot ? "none" : "";
    return dot;
  };

  const sync = () => {
    const st = getDrawingsState();
    const ds = erasing ? shown().filter((d) => !erasing!.has(d.id)) : shown();
    const ed = cell.ui.editing;
    layer.setState({
      drawings: drag ? ds.map((d) => (d.id === drag!.draft.id ? drag!.draft : d)) : ds,
      preview,
      selected: cell.ui.selected,
      hovered: hover,
      interactive: st.tool === "cursor" || st.tool === "eraser",
      eraser: st.tool === "eraser",
      editing: ed && !ed.isNew ? ed.draft.id : null,
      allHidden: getCanvasModes().hidden.drawings,
      ghosts: st.ghost && st.ghost.symbol === ctx.symbol && !getCanvasModes().hidden.drawings ? drawingsBefore(st.ghost.drawings, cutoff()) : [],
      pointer: applyPointer(st),
    });
    el.classList.toggle("drawing", st.tool !== "cursor" && st.tool !== "eraser");
  };

  const resetPending = () => {
    points = [];
    preview = null;
    freehand = null;
    down = null;
    lastClick = null;
    if (cell.ui.step) cell.set({ step: 0 });
  };

  /** Snap strength for this pointer event: holding Ctrl (Cmd) flips it between off and hard. */
  const snapFor = (e: { ctrlKey: boolean; metaKey: boolean }): SnapMode => {
    const mode = getDrawingsState().prefs.snap;
    if (!(e.ctrlKey || e.metaKey)) return mode;
    return mode === "off" ? "hard" : "off";
  };

  /**
   * Chart position under (x, y); `bar` snaps the time to the nearest bar, `snap` the price to its
   * open/high/low/close (and, with the +Indicators pref, to price-pane indicator lines at that bar).
   */
  const anchorAt = (x: number, y: number, bar: boolean, snap: SnapMode): Anchor | null => {
    const l = xToLogical(chart, x);
    const price = priceAt(y);
    if (l == null || price == null) return null;
    const time = logicalToTime(candles(), step(), bar ? Math.round(l) : l);
    if (time == null) return null;
    const index = Math.round(l);
    const c = snap !== "off" ? candles()[index] : undefined;
    if (!c) return { time, price };
    const tolerance = Math.abs(price - (priceAt(y + SOFT_SNAP_PX) ?? price));
    const levels = getDrawingsState().prefs.snapIndicators ? (ctx.indicatorLevels?.(index) ?? []) : [];
    return { time, price: snapPrice(c, price, snap, tolerance, levels) };
  };

  /** A new long/short with the stop 40px away and the target at 2R, 24 bars wide, sized like the last one. */
  const position = (type: "long" | "short", e: Anchor, id: string): Drawing => {
    const y = series.priceToCoordinate(e.price) ?? 0;
    const dir = type === "long" ? 1 : -1;
    const stop = priceAt(y + POSITION_RISK_PX * dir) ?? e.price * (1 - 0.01 * dir);
    const target = e.price + 2 * (e.price - stop);
    const l = toLogical(e.time) ?? 0;
    const end = logicalToTime(candles(), step(), Math.round(l) + POSITION_BARS) ?? e.time;
    const sizing = getDrawingsState().prefs.sizing;
    return { id, type, points: [e, { time: end, price: target }, { time: end, price: stop }], ...(sizing ? { sizing } : {}) };
  };

  /** The trade planner tool places the side last chosen in its style bar. */
  const build = (type: DrawingType, pts: Anchor[], id: string): Drawing =>
    isPlanner(type) ? position(getDrawingsState().prefs.plannerSide, pts[0], id) : { id, type, points: pts };

  /** Set while Shift+click measures from the cursor tool: back to the cursor after, even with sticky on. */
  let quickMeasure = false;

  const finish = (placed: Drawing) => {
    // The tool's saved style, the stamp to place, a planner's fee and qty decimals.
    // Made during a Rewind: remember the cursor time, so the drawing never shows before it.
    const d = tagReplayDrawing(withNewDefaults(placed, getDrawingsState().prefs), cutoff());
    resetPending();
    const keep = getDrawingsState().prefs.sticky && !quickMeasure;
    quickMeasure = false;
    if (toolDef(d.type).placement.kind !== "freehand" && !keep) setTool("cursor");
    if (toolDef(d.type).text === "content") {
      cell.startEdit(d, true);
      return;
    }
    commitDrawings(ctx.symbol, [...list(), d]);
    cell.select(d.id);
  };

  const finishPath = () => {
    const tool = getDrawingsState().tool;
    if (tool !== "path" || points.length < 2) return resetPending();
    finish(build("path", points, uid()));
  };

  const finishFreehand = () => {
    const tool = getDrawingsState().tool;
    const pts = freehand ?? [];
    freehand = null;
    preview = null;
    if ((tool === "brush" || tool === "highlighter") && pts.length >= 2) {
      finish({ id: uid(), type: tool, points: simplifyPath(pts, 0.8).map((p) => p.a) });
    }
    sync();
  };

  // --- Price alerts: bell click, shortcut and context menu all open the prefilled sheet ---------
  const lastClose = () => candles()[candles().length - 1]?.close ?? null;
  /** Tick-rounded price at `y` in the price pane, or the last price without a position. */
  const alertPriceAt = (y: number | null): number | null => {
    const p = y == null ? lastClose() : priceAt(y);
    return p == null || !Number.isFinite(p) || p <= 0 ? null : alertLevel(ctx.symbol, p);
  };
  const openAlertAt = (y: number | null) => {
    const p = alertPriceAt(y);
    if (p != null) cell.openAlert?.(p);
  };
  const openMenu = (at: Pt, area: ChartMenu["area"], fromKeyboard: boolean) => {
    const price = alertPriceAt(at.y);
    if (price == null) return;
    cell.set({
      menu: { x: at.x, y: at.y, flipX: at.x > el.clientWidth - 240, flipY: at.y > el.clientHeight - 90, price, area, fromKeyboard },
    });
  };
  const closeMenu = () => {
    if (cell.ui.menu) cell.set({ menu: null });
  };

  /** One placement click of the armed tool. */
  const place = (anchor: Anchor, at: Pt) => {
    const tool = getDrawingsState().tool;
    if (tool === "alert") {
      setTool("cursor");
      openAlertAt(at.y);
      return;
    }
    if (!isDrawingTool(tool)) return;
    const placement = toolDef(tool).placement;
    if (placement.kind === "freehand") return;
    if (placement.kind === "path") {
      const now = performance.now();
      const double = lastClick != null && now - lastClick.at < 350 && dist(lastClick, at) < 8;
      lastClick = { ...at, at: now };
      if (double) return finishPath();
      points = [...points, anchor];
      preview = build(tool, points, "preview");
      cell.set({ step: 1 });
      return;
    }
    const pts = [...points, anchor];
    if (pts.length < placement.count) {
      points = pts;
      cell.set({ step: pts.length });
      return;
    }
    finish(build(tool, pts, uid()));
  };

  const shift = (d: Drawing, dl: number, dp: number): Drawing => ({ ...d, points: shiftAnchors(d.points, candles(), step(), dl, dp) });

  const moveDrag = (dr: Drag, pt: Pt, e: PointerEvent): Drawing => {
    if (dr.part.kind === "body") {
      const l = xToLogical(chart, pt.x);
      const price = priceAt(pt.y);
      if (l == null || price == null) return dr.draft;
      return shift(dr.origin, Math.round(l - dr.startLogical), price - dr.startPrice);
    }
    const to = anchorAt(pt.x, pt.y, true, snapFor(e));
    return to ? dragHandle(dr.origin, dr.part.index, to) : dr.draft;
  };

  // --- Pointer handling -----------------------------------------------------------
  // Capture phase on the cell: runs before Chart.tsx (order lines) and the
  // chart's own listeners. A gesture we take is stopped there, so the chart
  // never pans underneath it. Presses on HTML overlays are left alone.
  const local = (e: MouseEvent): Pt => {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onCanvas = (e: Event) => e.target instanceof Element && el.contains(e.target) && e.target.closest(".chart") != null;
  const inPricePane = ({ x, y }: Pt) => x >= 0 && y >= 0 && x <= chart.timeScale().width() && y <= (chart.panes()[0]?.getHeight() ?? 0);

  const onPointerDown = (e: PointerEvent) => {
    if (e.button === 0 && cell.ui.menu && !(e.target instanceof Element && e.target.closest("[data-chart-menu]"))) closeMenu();
    if (e.button !== 0 || !onCanvas(e)) return;
    const pt = local(e);
    if (!inPricePane(pt) || cell.ui.editing) return; // an open editor commits on blur first
    let st = getDrawingsState();
    if (st.tool === "eraser") {
      // Press (and drag) over drawings to remove them; one undo step on release. Locked ones stay.
      erasing = new Set();
      eraseAt(pt);
      gesture = true;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (st.tool === "cursor" && e.shiftKey && !layer.hit(pt.x, pt.y)) {
      // Shift+click on empty chart: measure from here without picking the tool.
      setTool("measure", false);
      quickMeasure = true;
      st = getDrawingsState();
    }
    if (st.tool !== "cursor") {
      const isFreehand = isDrawingTool(st.tool) && toolDef(st.tool).placement.kind === "freehand";
      const anchor = anchorAt(pt.x, pt.y, !isFreehand, isFreehand ? "off" : snapFor(e));
      if (!anchor) return;
      if (isFreehand) freehand = [{ ...pt, a: anchor }];
      else down = { ...pt, anchor };
    } else {
      const hit = layer.hit(pt.x, pt.y);
      const origin = hit && shown().find((d) => d.id === hit.id);
      const startLogical = xToLogical(chart, pt.x);
      const startPrice = priceAt(pt.y);
      if (!hit || !origin || startLogical == null || startPrice == null) {
        cell.select(null);
        return; // empty space: let the chart pan
      }
      const now = performance.now();
      const again = lastPress?.id === origin.id && now - lastPress.at < 400;
      lastPress = { id: origin.id, at: now };
      cell.select(origin.id);
      if (again && toolDef(origin.type).text === "content") {
        lastPress = null;
        cell.startEdit(origin, false);
      } else if (again && cell.openSettings) {
        // Double press on any other drawing: its settings (exact anchors, timeframes, sizing).
        lastPress = null;
        cell.openSettings(origin.id);
      } else if (drawingMovable(origin, getCanvasModes())) {
        drag = { part: hit.part, origin, draft: origin, startLogical, startPrice, moved: false };
      }
      sync();
    }
    gesture = true;
    e.preventDefault(); // also suppresses the compatibility mousedown
    e.stopPropagation();
  };

  /** Marks the movable drawing under `pt` for the eraser (it disappears at once, goes on release). */
  const eraseAt = (pt: Pt) => {
    if (!erasing) return;
    const h = layer.hit(pt.x, pt.y);
    const d = h && shown().find((x) => x.id === h.id);
    if (!d || erasing.has(d.id) || !drawingMovable(d, getCanvasModes())) return;
    erasing.add(d.id);
    if (cell.ui.selected === d.id) cell.select(null);
    if (hover === d.id) hover = null;
    sync();
  };

  const finishErase = () => {
    const gone = erasing;
    erasing = null;
    if (gone?.size) commitDrawings(ctx.symbol, list().filter((d) => !gone.has(d.id)));
    sync();
  };

  const swallow = (e: Event) => {
    if (gesture) e.stopPropagation();
  };

  const onPointerMove = (e: PointerEvent) => {
    const pt = local(e);
    const wasAt = hoverAt;
    hoverAt = e.pointerType !== "touch" && onCanvas(e) && inPricePane(pt) ? pt : null;
    if (erasing) {
      eraseAt(pt);
      return;
    }
    if (drag) {
      drag.draft = moveDrag(drag, pt, e);
      drag.moved = true;
      sync();
      return;
    }
    const st = getDrawingsState();
    if (freehand && (st.tool === "brush" || st.tool === "highlighter")) {
      if (dist(freehand[freehand.length - 1], pt) < 2) return;
      const a = anchorAt(pt.x, pt.y, false, "off");
      if (!a) return;
      freehand.push({ ...pt, a });
      preview = { id: "preview", type: st.tool, points: freehand.map((p) => p.a) };
      sync();
      return;
    }
    if (st.tool === "cursor" || st.tool === "eraser") {
      const id = onCanvas(e) && inPricePane(pt) ? (layer.hit(pt.x, pt.y)?.id ?? null) : null;
      // The Dot pointer style repaints as the pointer moves.
      const dotMoves = st.prefs.cursor === "dot" && (hoverAt != null || wasAt != null);
      if (id !== hover || dotMoves) {
        hover = id;
        sync();
      }
      return;
    }
    if (st.tool === "alert") return;
    // Rubber-band preview from the points placed so far, or from where a press-drag began.
    const placement = toolDef(st.tool).placement;
    if (placement.kind === "freehand" || (placement.kind === "points" && placement.count < 2)) return;
    const base = points.length ? points : down && dist(down, pt) > DRAG_PX ? [down.anchor] : [];
    const end = base.length && inPricePane(pt) ? anchorAt(pt.x, pt.y, true, snapFor(e)) : null;
    if (end) {
      preview = build(st.tool, [...base, end], "preview");
      sync();
    }
  };

  const onPointerUp = (e: PointerEvent) => {
    gesture = false;
    if (erasing) return finishErase();
    if (drag) {
      const dr = drag;
      drag = null;
      if (dr.moved) commitDrawings(ctx.symbol, list().map((d) => (d.id === dr.draft.id ? dr.draft : d)));
      sync();
      return;
    }
    if (freehand) return finishFreehand();
    const start = down;
    down = null;
    if (!start) return;
    const pt = local(e);
    const dragged = dist(pt, start) > DRAG_PX;
    const anchor = dragged ? anchorAt(pt.x, pt.y, true, snapFor(e)) : start.anchor;
    if (!anchor) return;
    const tool = getDrawingsState().tool;
    // Press-drag-release places the first two points in one gesture.
    if (dragged && points.length === 0 && isDrawingTool(tool)) {
      const placement = toolDef(tool).placement;
      if (placement.kind === "path" || (placement.kind === "points" && placement.count > 1)) points = [start.anchor];
    }
    place(anchor, dragged ? pt : start);
    sync();
  };

  const onPointerCancel = () => {
    gesture = false;
    erasing = null;
    down = null;
    drag = null;
    freehand = null;
    preview = null;
    sync();
  };

  /** Right-click on the price pane or its price scale: our menu with "Alert at <price>". */
  const onContextMenu = (e: MouseEvent) => {
    if (!onCanvas(e) || cell.ui.editing) return;
    const pt = local(e);
    const paneH = chart.panes()[0]?.getHeight() ?? 0;
    if (pt.x < 0 || pt.y < 0 || pt.y > paneH) return; // other panes keep the browser menu
    e.preventDefault();
    openMenu(pt, pt.x > chart.timeScale().width() ? "scale" : "chart", false);
  };

  // --- Keyboard (focused chart only) -------------------------------------------------
  /** Runs a keymap action: arm a tool (again to disarm), cycle snap, toggle sticky, hide everything. */
  const runAction = (a: DrawingKeyAction) => {
    const { tool, prefs } = getDrawingsState();
    if (a === "snap") setPrefs({ snap: nextSnap(prefs.snap) });
    else if (a === "sticky") setPrefs({ sticky: !prefs.sticky });
    else if (a === "hideAll") toggleHidden("all");
    else setTool(tool === a || (isPlanner(a) && isPlanner(tool)) ? "cursor" : a); // a tool, or the eraser
  };

  const onKey = (e: KeyboardEvent) => {
    // Keys typed into a field, or pressed in a dock/sidebar panel, dialog or menu, belong there.
    if (!ctx.active || e.defaultPrevented || chartKeysBlocked(e.target) || cell.ui.editing) return;
    const sel = shown().find((d) => d.id === cell.ui.selected);
    if (e.key === "Escape") {
      closeMenu();
      resetPending();
      // Layered: an armed tool is put away first, the selection stays; the next Esc clears the selection.
      if (getDrawingsState().tool !== "cursor") {
        e.preventDefault();
        setTool("cursor");
      } else cell.select(null);
      sync();
      return;
    }
    const action = actionFor(e, resolveKeymap(getDrawingsState().prefs.keymap));
    if (action) {
      // Chart keys of other features (indicator picker, Rewind) are left for their own listeners.
      if (isDrawingAction(action)) {
        e.preventDefault();
        runAction(action);
      }
      return;
    }
    if (isAlertKey(e)) {
      e.preventDefault();
      openAlertAt(hoverAt?.y ?? null);
      return;
    }
    if (isMenuKey(e)) {
      e.preventDefault();
      const last = lastClose();
      const y = hoverAt?.y ?? (last == null ? null : series.priceToCoordinate(last));
      if (y != null) openMenu({ x: hoverAt?.x ?? Math.max(0, chart.timeScale().width() - 200), y }, "chart", true);
      return;
    }
    if (e.key === "Enter" && getDrawingsState().tool === "alert") {
      e.preventDefault();
      setTool("cursor");
      openAlertAt(null);
      return;
    }
    if (e.key === "Enter" && getDrawingsState().tool === "path") {
      e.preventDefault();
      finishPath();
      sync();
      return;
    }
    if (!sel) return;
    const movable = drawingMovable(sel, getCanvasModes());
    const mod = e.ctrlKey || e.metaKey;
    if ((e.key === "Delete" || e.key === "Backspace") && !mod) {
      e.preventDefault();
      if (!movable) return;
      removeDrawing(ctx.symbol, sel.id);
      cell.select(null);
    } else if (mod && !e.altKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      cell.select(cloneDrawing(ctx.symbol, sel, shift(sel, CLONE_BARS, 0).points).id);
    } else if (e.key.startsWith("Arrow") && !mod && !e.altKey && movable && (e.target === document.body || el.contains(e.target as Node))) {
      e.preventDefault();
      const n = e.shiftKey ? 10 : 1;
      const y = series.priceToCoordinate(sel.points[0].price) ?? 0;
      const px = Math.abs((priceAt(y) ?? 0) - (priceAt(y + 1) ?? 0));
      const moves: Record<string, [number, number]> = { ArrowLeft: [-n, 0], ArrowRight: [n, 0], ArrowUp: [0, px * n], ArrowDown: [0, -px * n] };
      const [dl, dp] = moves[e.key] ?? [0, 0];
      commitDrawings(ctx.symbol, list().map((d) => (d.id === sel.id ? shift(d, dl, dp) : d)));
    }
  };

  let lastTool = getDrawingsState().tool;
  const offStore = subscribeDrawings(() => {
    const st = getDrawingsState();
    if (st.tool !== lastTool) {
      lastTool = st.tool;
      resetPending();
      hover = null;
    }
    if (cell.ui.selected && !shown().some((d) => d.id === cell.ui.selected)) cell.select(null);
    sync();
  });
  // Rewind moves the cursor: drawings past it drop out (and can't stay selected or hovered).
  const offReplay = subscribeReplay(() => {
    if (cell.ui.selected && !shown().some((d) => d.id === cell.ui.selected)) cell.select(null);
    if (hover && !shown().some((d) => d.id === hover)) hover = null;
    sync();
  });
  const offCell = cell.subscribe(sync);
  const offModes = subscribeCanvasModes(() => {
    // Hidden drawings can't stay selected or hovered.
    if (getCanvasModes().hidden.drawings) {
      hover = null;
      if (cell.ui.selected) cell.select(null);
    }
    sync();
  });

  el.addEventListener("pointerdown", onPointerDown, true);
  el.addEventListener("contextmenu", onContextMenu, true);
  el.addEventListener("mousedown", swallow, true);
  el.addEventListener("touchstart", swallow, true);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerCancel);
  window.addEventListener("keydown", onKey);
  sync();

  return {
    update(next) {
      if (next.symbol !== ctx.symbol || !next.active) {
        cell.finishEdit(true); // saves to the symbol it was typed on
        resetPending();
        cell.select(null);
        closeMenu();
      }
      ctx = next;
      cell.symbol = next.symbol;
      // A drawing kept off this timeframe can't stay selected.
      if (cell.ui.selected && !shown().some((d) => d.id === cell.ui.selected)) cell.select(null);
      sync();
    },
    destroy() {
      offStore();
      offCell();
      offModes();
      offReplay();
      el.removeEventListener("pointerdown", onPointerDown, true);
      el.removeEventListener("contextmenu", onContextMenu, true);
      el.removeEventListener("mousedown", swallow, true);
      el.removeEventListener("touchstart", swallow, true);
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("keydown", onKey);
      el.classList.remove("drawing");
      series.detachPrimitive(layer);
    },
  };
}
