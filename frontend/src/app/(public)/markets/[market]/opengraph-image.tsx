import { ogCard, OG_SIZE } from "@/components/site/ogCard";
import { MARKETS, marketBySlug } from "@/lib/seoMarkets";

export const dynamicParams = false;
export const generateStaticParams = () => MARKETS.map((x) => ({ market: x.slug }));

export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "Markets";

export default async function Image({ params }: { params: Promise<{ market: string }> }) {
  const m = marketBySlug((await params).market);
  return ogCard(m?.name ?? "Markets", "Charts with indicators and order flow");
}
