/** App mark: three rising candles on the accent gradient. The candles "breathe" on hover (see .brand-mark in globals.css). */
export default function BrandMark({ withName = false }: { withName?: boolean }) {
  return (
    <span className="brand">
      <span className="brand-mark" aria-hidden>
        <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor">
          <rect className="brand-candle" x="3" y="9" width="3" height="7" rx="1.2" />
          <rect className="brand-candle" x="8.5" y="6" width="3" height="10" rx="1.2" />
          <rect className="brand-candle" x="14" y="3" width="3" height="13" rx="1.2" />
        </svg>
      </span>
      {withName ? <span className="brand-name">Depthwise</span> : <span className="sr-only">Depthwise</span>}
    </span>
  );
}
