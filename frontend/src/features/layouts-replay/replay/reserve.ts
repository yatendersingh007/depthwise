/**
 * Height the chart canvas gives up at the bottom of its cell while Rewind runs: everything from
 * the highest bottom-docked Rewind element (the transport, and the badge when a narrow cell docks
 * it above the transport) down to the cell's bottom edge, plus a small gap. The transport wraps
 * onto more lines in narrow cells, so a fixed reserve would let it cover the lowest pane and the
 * time axis.
 */
export function rewindReserve(cellBottom: number, dockedTops: readonly number[], gap = 3): number {
  const tops = dockedTops.filter((t) => Number.isFinite(t) && t < cellBottom);
  if (tops.length === 0) return 0;
  return Math.ceil(cellBottom - Math.min(...tops) + gap);
}
