import { BRAND_BANDS, BRAND_BASE, BRAND_LINE, BRAND_LINE_WIDTH } from "./brandGeometry";

/**
 * App mark ("Strata"): bands of liquidity from deep purple to cream, with a price line cutting
 * through. The tile's rounded corners come from .brand-mark (overflow hidden), so the SVG needs no
 * clip path or ids and can appear any number of times on a page. On hover the line redraws itself
 * (see .brand-line in globals.css). Shapes: brandGeometry.ts; masters: public/brand/.
 */
export default function BrandMark({ withName = false }: { withName?: boolean }) {
  return (
    <span className="brand">
      <span className="brand-mark" aria-hidden>
        <svg viewBox="0 0 100 100" width="100%" height="100%" preserveAspectRatio="xMidYMid slice">
          <rect width="100" height="100" fill={BRAND_BASE} />
          {BRAND_BANDS.map((b) => (
            <path key={b.fill} d={b.d} fill={b.fill} />
          ))}
          <path className="brand-line" pathLength={1} d={BRAND_LINE} fill="none" stroke="#FFFFFF" strokeWidth={BRAND_LINE_WIDTH} strokeLinecap="round" />
        </svg>
      </span>
      {withName ? <span className="brand-name">Depthwise</span> : <span className="sr-only">Depthwise</span>}
    </span>
  );
}
