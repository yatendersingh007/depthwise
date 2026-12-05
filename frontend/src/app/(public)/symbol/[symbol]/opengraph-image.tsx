import { ogCard, OG_SIZE } from "@/components/site/ogCard";
import { SEO_SYMBOLS, symbolBySlug, symbolHeading } from "@/lib/seoMarkets";

export const dynamicParams = false;
export const generateStaticParams = () => SEO_SYMBOLS.map((x) => ({ symbol: x.slug }));

export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "Market chart";

export default async function Image({ params }: { params: Promise<{ symbol: string }> }) {
  const s = symbolBySlug((await params).symbol);
  return ogCard(s ? symbolHeading(s) : "Market chart", "Chart, indicators and order flow");
}
