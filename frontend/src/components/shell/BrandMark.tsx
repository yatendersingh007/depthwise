/**
 * App mark ("Strata"): bands of liquidity from deep purple to cream, with a price line cutting
 * through. The tile's rounded corners come from .brand-mark (overflow hidden), so the SVG needs no
 * clip path or ids and can appear any number of times on a page. On hover the line redraws itself
 * (see .brand-line in globals.css). Masters: public/brand/.
 */
export default function BrandMark({ withName = false }: { withName?: boolean }) {
  return (
    <span className="brand">
      <span className="brand-mark" aria-hidden>
        <svg viewBox="0 0 100 100" width="100%" height="100%" preserveAspectRatio="xMidYMid slice">
          <rect width="100" height="100" fill="#FCD3A1" />
          <path d="M0 0 H100 V71 C78 71 66 61 44 63 S12 66 0 66 Z" fill="#F67E57" />
          <path d="M0 0 H100 V51 C78 51 66 41 44 43 S12 46 0 46 Z" fill="#D93F7C" />
          <path d="M0 0 H100 V31 C78 31 66 21 44 23 S12 26 0 26 Z" fill="#4B2378" />
          <path
            className="brand-line"
            pathLength={1}
            d="M8 84 C14 76 18 56 26 58 C34 60 32 74 40 66 C48 58 48 16 58 18 C66 20 64 38 74 38 C82 38 86 32 92 26"
            fill="none"
            stroke="#FFFFFF"
            strokeWidth="7"
            strokeLinecap="round"
          />
        </svg>
      </span>
      {withName ? <span className="brand-name">Depthwise</span> : <span className="sr-only">Depthwise</span>}
    </span>
  );
}
