/**
 * One plain sentence per scorecard tile (strategy-30), shown as an info tip next to the label.
 * Keyed by the tile label, so a tile without an entry is caught by the tests.
 */
export const METRIC_INFO = {
  "Net P&L": "Change in account value over the test, after costs, with open positions valued at the last close.",
  "Buy & hold": "Return from splitting the starting capital equally across the tested symbols on the first bar and holding to the end.",
  "vs buy & hold": "Net return minus the buy-and-hold return: above zero means the strategy beat simply holding.",
  CAGR: "Compound yearly growth rate the net return works out to over the tested period.",
  "Unrealized P&L": "Profit or loss of positions still open after the last bar, valued at its close and left out of the closed-trade stats.",
  "Max drawdown": "Largest fall in account value from a previous high, in percent and in quote currency.",
  Sharpe: "Average return per bar divided by its volatility, scaled to a year; higher means steadier gains.",
  Sortino: "Like Sharpe, but only falling bars count as risk, so upside swings are not penalised.",
  Calmar: "Yearly growth rate divided by the maximum drawdown: how much the strategy earned for its worst fall.",
  Exposure: "Share of bars on which at least one position was open.",
  "Closed trades": "Trades that opened and closed within the test.",
  "Win rate": "Share of closed trades that made money, with the count of winners out of all closed trades.",
  "Profit factor": "Gross profit divided by gross loss of closed trades; above 1 means winners outweighed losers.",
  "Closed P&L": "Sum of the profit and loss of closed trades, after their costs.",
  "Avg trade": "Average closed-trade result in percent of its entry value.",
  Expectancy: "Average profit or loss per closed trade in quote currency: what one more trade is worth on past form.",
  "Avg bars in trade": "Average number of bars a closed trade stayed open.",
  "Largest win": "Best single closed trade in quote currency.",
  "Largest loss": "Worst single closed trade in quote currency.",
  "Max consec. wins": "Longest run of winning closed trades in a row.",
  "Max consec. losses": "Longest run of losing closed trades in a row; a guide to how long a bad patch can last.",
  "Fees paid": "Commission paid on every fill, open positions' entries included.",
  Slippage: "Cost of filling worse than the quoted price on market orders and stops.",
  Funding: "Net funding paid on perpetual positions; negative when the strategy received funding.",
  "Total costs": "Commission, slippage and funding together.",
  Liquidations: "Positions closed because account equity fell to the maintenance margin under leverage.",
} as const satisfies Record<string, string>;

export type MetricLabel = keyof typeof METRIC_INFO;

export const metricInfo = (label: string): string | undefined => (METRIC_INFO as Record<string, string>)[label];
