import { registerChartOverlay, registerOverlay } from "@/lib/registry";
import AnchorPicker from "./AnchorPicker";
import IndicatorLegend from "./IndicatorLegend";
import IndicatorPicker from "./IndicatorPicker";
import PaneHeaders from "./PaneHeaders";
import VolumeProfileLayer from "./VolumeProfileLayer";
import "./indicators.css";

/**
 * Indicator system: the picker sheet (opened by the toolbar's Indicators
 * button or the rebindable chart key, Shift+I by default), legend rows and pane headers on each chart, anchored-VWAP anchoring and the
 * visible-range volume profile. Series drawing stays in Chart.tsx via lib/plots.
 */
registerOverlay({ id: "indicators", title: "Indicators", variant: "sheet", component: IndicatorPicker });
registerChartOverlay({ id: "indicator-legend", component: IndicatorLegend });
registerChartOverlay({ id: "indicator-panes", component: PaneHeaders });
registerChartOverlay({ id: "indicator-anchor", component: AnchorPicker });
registerChartOverlay({ id: "volume-profile", component: VolumeProfileLayer });
