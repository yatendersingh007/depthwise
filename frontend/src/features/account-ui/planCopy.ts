import type { PlanLimits } from "@/lib/auth";

interface Row {
  feature: keyof PlanLimits;
  text: string;
  included: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Human copy for a plan's limits, in display order. */
export function planRows(l: PlanLimits): Row[] {
  return [
    { feature: "charts", text: `${l.charts} charts per layout`, included: true },
    {
      feature: "indicatorsPerChart",
      text: l.indicatorsPerChart === null ? "Unlimited indicators" : `${plural(l.indicatorsPerChart, "indicator")} per chart`,
      included: true,
    },
    { feature: "serverAlerts", text: `${plural(l.serverAlerts, "server alert")} that fire while you're away`, included: l.serverAlerts > 0 },
    { feature: "webhooks", text: "Webhook alerts", included: l.webhooks },
    { feature: "aiCreditsPerMonth", text: `${plural(l.aiCreditsPerMonth, "AI assistant request")} a month`, included: l.aiCreditsPerMonth > 0 },
    { feature: "orderFlowHistoryDays", text: `${plural(l.orderFlowHistoryDays, "day")} of order-flow history`, included: l.orderFlowHistoryDays > 0 },
    { feature: "portfolioBacktests", text: "Portfolio backtests", included: l.portfolioBacktests },
    {
      feature: "stateBytes",
      text: `Cloud sync: ${plural(l.stateKeys, "item")}, ${Math.round(l.stateBytes / (1024 * 1024))} MB`,
      included: true,
    },
  ];
}

