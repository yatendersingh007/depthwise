import { useId } from "react";
import { BRAND_CUT, BRAND_D, BRAND_FROM, BRAND_TO, brandCutWidth } from "./brandGeometry";

/**
 * App mark ("Cut D"): a solid violet → cyan D with a price line carved through it. The cut is a
 * real mask, so whatever sits behind the mark shows through the line. Ids come from useId: the
 * mark can appear several times on a page. `size` (px) picks the heavier small-size cut at
 * 32 px and under; the box itself is sized by .brand-mark. Shapes: brandGeometry.ts; masters: public/brand/.
 */
export default function BrandMark({ withName = false, size = 38 }: { withName?: boolean; size?: number }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const grad = `dw-g-${uid}`;
  const mask = `dw-m-${uid}`;
  return (
    <span className="brand">
      <span className="brand-mark" aria-hidden>
        <svg viewBox="0 0 100 100" width="100%" height="100%">
          <defs>
            <linearGradient id={grad} x1="0" y1="0" x2="100" y2="100" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor={BRAND_FROM} />
              <stop offset="1" stopColor={BRAND_TO} />
            </linearGradient>
            <mask id={mask} maskUnits="userSpaceOnUse" x="-10" y="-10" width="120" height="120">
              <rect x="-10" y="-10" width="120" height="120" fill="#fff" />
              <path className="brand-cut" d={BRAND_CUT} fill="none" stroke="#000" strokeWidth={brandCutWidth(size)} strokeLinecap="round" strokeLinejoin="round" />
            </mask>
          </defs>
          <path d={BRAND_D} fill={`url(#${grad})`} mask={`url(#${mask})`} />
        </svg>
      </span>
      {withName ? <span className="brand-name" translate="no">Depthbeam</span> : <span className="sr-only" translate="no">Depthbeam</span>}
    </span>
  );
}
