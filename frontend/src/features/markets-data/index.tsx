import { registerSidebarTab } from "@/lib/registry";
import MacroPanel from "./MacroPanel";
import PulsePanel from "./PulsePanel";

/**
 * Markets data feature (Tier 0 data plan): the Pulse tab (crypto market cap and dominance,
 * sentiment, headlines) and the Macro tab (FX, metals, yields, rates, crude). Each source's credit
 * sits beside its values and in the footer; sources the server has switched off are hidden.
 */

const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };

registerSidebarTab({
  id: "pulse",
  order: 125,
  title: "Pulse",
  icon: (
    <svg className="icon" width={18} height={18} viewBox="0 0 24 24" {...stroke} aria-hidden>
      <path d="M3 12h4l2-5 4 10 2-5h6" />
    </svg>
  ),
  component: PulsePanel,
});

registerSidebarTab({
  id: "macro",
  order: 127,
  title: "Macro",
  icon: (
    <svg className="icon" width={18} height={18} viewBox="0 0 24 24" {...stroke} aria-hidden>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.2-3.8-8.5S9.4 5.9 12 3.5z" />
    </svg>
  ),
  component: MacroPanel,
});
