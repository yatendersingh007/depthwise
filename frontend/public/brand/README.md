# Depthwise brand: "Cut D"

A solid D with a price line carved through it. Bold, simple, and built to hold up at 16 px.

The D is filled with a violet → cyan gradient; the price line is **negative space** (a mask), not a
white or dark stroke painted on top. Whatever sits behind the mark shows through the cut, so it
works unchanged on dark glass, light glass, photos of the app and the ink app tile.

## Files

| File | Use |
|---|---|
| `depthwise-mark.svg` | Master mark, regular cut (line 10/100). Bare, transparent. 33 px and up: in-app, site, social, print. |
| `depthwise-mark-small.svg` | Small-size cut (line 13/100), bare. 16 to 32 px. |
| `depthwise-icon-large.svg` | App icon: the mark at 66 % on the ink tile, regular cut. 128 px and up. |
| `depthwise-icon.svg` | App icon, small cut. 16 to 64 px (and the manifest's `any`-size icon). |
| `depthwise-icon-{16,32,64}.png` | Tile renders from the small cut. |
| `depthwise-icon-{192,512}.png` | Tile renders from the large cut (PWA manifest). |
| `depthwise-mark-{16,32}.png` / `-{64,192,512}.png` | Bare, transparent renders (small cut / regular cut). |
| `../../src/app/icon.svg` | Browser favicon: bare mark, small cut (checked at 16 px on light and dark tab strips). |
| `../../src/app/apple-icon.png` | iOS home-screen icon, 180 px, full bleed on the ink tile (iOS rounds it). |
| `share-image-source.html` | Source of the link-preview images (see below). |

PNG renders are rasterised by headless Chrome from the SVGs above; re-render them whenever a master
changes (load each SVG into an `<img>`, draw it on a canvas at the target size, save as PNG).

## Geometry (100 × 100 box)

- D: `M21 8 H44 C73 8 90 27 90 50 C90 73 73 92 44 92 H21 Q11 92 11 82 V18 Q11 8 21 8 Z`
- Cut: `M-4 76 L29 53 L47 65 L94 25`, round caps and joins. Width 10 (regular), 13 (16 to 32 px).
  The cut runs past the D on both sides so both ends are open.
- In code: `src/components/shell/brandGeometry.ts` (also `drawBrandMark` for canvases, which carves
  with a `destination-out` stroke on an offscreen canvas so the cut stays transparent).

## Colour

| | Value |
|---|---|
| Gradient start (top-left) | `#8B5CF6` violet |
| Gradient end (bottom-right) | `#22D3EE` cyan |
| App tile | `#0B0F19` ink, with a `#2A1F5C` glow at the top-left; 1.5/100 white hairline at 12 % |
| Wordmark on dark | `#EEF0FA` |
| Wordmark on light | `#10121F` |

The UI accent is built from the same two hues (`--brand-from` / `--brand-to` in `globals.css`;
`--accent-*` are tuned versions for contrast). Never recolour the mark itself.

## Wordmark and lockup

"Depthwise" in Plus Jakarta Sans ExtraBold (800), letter-spacing −0.02em. The mark sits left of the
wordmark, vertically centred, with a gap of about 0.25× the mark's height; the mark is about 1.6×
the wordmark's cap height.

## Clear space and minimum size

- Keep clear space of at least 25 % of the mark's height on every side (no text, edges or other
  marks inside it). The app tile's own padding (17 %) already provides this.
- Minimum size: 16 px (small cut). Use the small cut for 16 to 32 px and the regular cut from 33 px.

## Dark and light usage

- **Dark** backgrounds and dark glass: the bare mark, as is. A soft violet glow under it is fine
  (`.brand-mark` uses `--brand-glow`).
- **Light** backgrounds and white glass: the bare mark, as is; the gradient keeps ≥ 3:1 against
  white along the violet half, and the cut stays legible. Don't add a dark outline.
- Where you need a fixed, opaque badge (app stores, home screens, avatars), use the ink tile
  (`depthwise-icon*.svg`), on both light and dark.

## Don'ts

- Don't paint the cut in a colour (it must stay negative space), and don't close either end of it.
- Don't recolour, reverse or flatten the gradient, or swap its direction.
- Don't stretch, rotate, outline or add bevels, inner shadows or textures.
- Don't put the bare mark on a busy photo or a mid-tone that matches the gradient (use the tile).
- Don't use the regular cut below 33 px or the small cut above 64 px.
- Don't rebuild the wordmark in another typeface or weight.

## In the app

- `components/shell/BrandMark.tsx`: inline SVG; gradient and mask ids come from `useId`, so the mark
  can appear any number of times on a page. Sized by `.brand-mark` (38 px rail, 34 px phone top bar).
- **Share image** (link previews on X, WhatsApp, Slack, LinkedIn): `src/app/opengraph-image.png` and
  `twitter-image.png`, 1200×630, with alt text beside them. Source: `share-image-source.html` here
  (open it at 1200×630 and screenshot to regenerate). Set `NEXT_PUBLIC_SITE_URL` in production so
  previews use absolute links.
- **Chart image exports** draw the small cut at 26 px in each footer, next to the wordmark
  (`features/layouts-replay/chart/screenshot.ts`, via `drawBrandMark`).
