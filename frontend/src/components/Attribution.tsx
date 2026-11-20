/**
 * Required attribution for TradingView Lightweight Charts™ (Apache 2.0 NOTICE
 * text + link to tradingview.com). The chart also shows TradingView's logo
 * link via `layout.attributionLogo`.
 */
export default function Attribution() {
  return (
    <footer className="attribution">
      <span>
        TradingView Lightweight Charts™ Copyright (c) 2025 TradingView, Inc.{" "}
        <a href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">
          https://www.tradingview.com/
        </a>
      </span>
      <span className="sep">·</span>
      <span>
        Market data:{" "}
        <a href="https://developers.binance.com/docs/binance-spot-api-docs" target="_blank" rel="noopener noreferrer">
          Binance public API
        </a>
      </span>
    </footer>
  );
}
