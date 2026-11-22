# Depthwise brand: "Strata"

Bands of liquidity, from deep purple to cream, with a price line cutting through.

| File | Use |
|---|---|
| `depthwise-mark.svg` | Master mark (six bands, line overshooting the tile). 96 px and up: site hero, social images, print. |
| `depthwise-icon-large.svg` | App icon, large cut (six bands, line inside the tile). 128 px and up. |
| `depthwise-icon.svg` | App icon, small cut (four bands, bold line). 16 to 64 px. |
| `depthwise-icon-{512,192,64,32,16}.png` | Rendered icons (512/192 from the large cut, the rest from the small cut). |
| `../../src/app/icon.svg` | Browser favicon (small cut, straight zig-zag line so it reads at 16 px). |
| `../../src/app/apple-icon.png` | iOS home-screen icon, 180 px, full bleed (iOS rounds it). |

Colours, top to bottom: `#2E1A4F` `#5B2A86` `#A3349A` `#E5486F` `#F67E57` `#F9AE72` `#FCE3B4` (small cut: `#4B2378` `#D93F7C` `#F67E57` `#FCD3A1`). Line: white.

Wordmark: "Depthwise" in Plus Jakarta Sans ExtraBold (800), letter-spacing -0.02em, white on dark or `#0B0F19` on light. Keep the mark and wordmark apart by about 0.3x the mark's height.

Don't recolour the bands, add effects, stretch the tile or put the mark on a busy photo. In the app the mark is `components/shell/BrandMark.tsx` (inline SVG, clipped by `.brand-mark`).

## Also

- **Share image** (link previews on X, WhatsApp, Slack, LinkedIn): `src/app/opengraph-image.png` and `twitter-image.png`, 1200×630, with alt text beside them. Source: `share-image-source.html` here (open it at 1200×630 and screenshot to regenerate). Set `NEXT_PUBLIC_SITE_URL` in production so previews use absolute links.
- **Chart image exports** draw the small cut at 26 px in each footer, next to the wordmark (`features/layouts-replay/chart/screenshot.ts`, shapes from `components/shell/brandGeometry.ts`).
