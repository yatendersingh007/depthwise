/**
 * Feature barrel: the only file features share. Each feature lives in its own
 * folder (src/features/<name>/) and registers its UI from an index.ts there,
 * using the register* functions in src/lib/registry.ts. Add exactly one
 * side-effect import line per feature below, kept in alphabetical order.
 * See frontend/DESIGN.md, "Extension points".
 */
import "./account-ui";
import "./ai-analyst";
import "./drawings";
import "./execution";
import "./indicators";
import "./layouts-replay";
import "./markets";
import "./markets-data";
import "./orderflow";
import "./screener";
import "./server-alerts";
import "./strategy-lab";
export {};
