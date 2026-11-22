import { registerOverlay, registerSearchExtra, registerSidebarTab, registerTopBarAction } from "@/lib/registry";
import { useWorkspace } from "@/lib/workspace";
import { sourceShown, useDataSources } from "./api";
import MacroPanel from "./MacroPanel";
import PulsePanel from "./PulsePanel";
import SearchExtras from "./SearchExtras";
import { WORLD_OVERLAY } from "./widgets";
import WorldMarkets from "./WorldMarkets";

/**
 * Markets data feature (Tier 0 data plan): the Pulse tab (crypto market cap and dominance,
 * sentiment, headlines), the Macro tab (FX, metals, yields, rates, crude), the World markets widget
 * view (India, US & global, economic calendar) and its entries in the symbol search. Each source's
 * credit sits beside its values and in the footer; sources the server has switched off are hidden.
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

registerOverlay({ id: WORLD_OVERLAY, title: "World markets", variant: "bare", component: WorldMarkets });

registerSearchExtra({ id: "world-markets", component: SearchExtras });

registerTopBarAction({
  id: "world-markets",
  order: 140,
  secondary: true,
  component: function WorldMarketsButton() {
    const ws = useWorkspace();
    const sources = useDataSources();
    if (!sourceShown(sources, "tradingview")) return null;
    return (
      <button className="pill-btn" onClick={() => ws.openOverlay(WORLD_OVERLAY)} title="Indian and US markets, economic calendar (delayed, in widgets)">
        <svg className="icon" width={16} height={16} viewBox="0 0 24 24" {...stroke} aria-hidden>
          <circle cx="12" cy="12" r="8.5" />
          <path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.2 3.8 8.5s-1.2 6.1-3.8 8.5" />
        </svg>
        <span className="pill-label">World</span>
      </button>
    );
  },
});
