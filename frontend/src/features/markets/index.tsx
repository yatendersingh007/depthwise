import { NONCOMMERCIAL_VENUES_ENABLED } from "@/lib/markets";
import { registerChartPlugin, registerSidebarTab } from "@/lib/registry";
import { fundingPane, openInterestPane } from "./chartPanes";
import DerivativesPanel from "./DerivativesPanel";
import VenuesPanel from "./VenuesPanel";

/** Markets feature: Binance USD-M derivatives, plus cross-venue aggregates in development builds. */
registerSidebarTab({
  id: "derivatives",
  order: 120,
  title: "Derivatives",
  icon: (
    <svg className="icon" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M3 17c3 0 4-10 7-10s4 10 7 10 3-4 4-4" />
      <path d="M3 21h18" />
    </svg>
  ),
  component: DerivativesPanel,
});

// The Venues tab compares Binance with Bybit and OKX, whose public data is licensed for
// non-commercial use only, so it exists only in builds with NEXT_PUBLIC_ENABLE_NONCOMMERCIAL_VENUES
// (the backend serves its routes only with ENABLE_NONCOMMERCIAL_VENUES).
if (NONCOMMERCIAL_VENUES_ENABLED) {
  registerSidebarTab({
    id: "venues",
    order: 130,
    title: "Venues",
    icon: (
      <svg className="icon" width={18} height={18} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <circle cx="6" cy="7" r="3" />
        <circle cx="18" cy="7" r="3" />
        <circle cx="12" cy="17" r="3" />
        <path d="M8.5 8.8 10.5 15M15.5 8.8 13.5 15M9 7h6" />
      </svg>
    ),
    component: VenuesPanel,
  });
}

registerChartPlugin(fundingPane);
registerChartPlugin(openInterestPane);
