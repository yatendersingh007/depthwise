/**
 * Runs a chart cleanup call that may hit an already-disposed chart: on unmount
 * Chart.tsx can remove the chart before chart-overlay effects clean up.
 */
export function safely(fn: () => void) {
  try {
    fn();
  } catch {
    // The chart (or series) is gone, and so is what we were detaching from.
  }
}
