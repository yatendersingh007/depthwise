import { registerChartOverlay, registerOverlay } from "@/lib/registry";
import AnchorPicker from "./AnchorPicker";
import IndicatorLegend from "./IndicatorLegend";
import IndicatorPicker from "./IndicatorPicker";
import VolumeProfileLayer from "./VolumeProfileLayer";
import "./indicators.css";

/**
 * Indicator system: the picker modal (opened by the toolbar's Indicators
 * button or "/"), legend rows on each chart, anchored-VWAP anchoring and the
 * visible-range volume profile. Series drawing stays in Chart.tsx via lib/plots.
 */
registerOverlay({ id: "indicators", title: "Indicators", variant: "modal", component: IndicatorPicker });
registerChartOverlay({ id: "indicator-legend", component: IndicatorLegend });
registerChartOverlay({ id: "indicator-anchor", component: AnchorPicker });
registerChartOverlay({ id: "volume-profile", component: VolumeProfileLayer });
