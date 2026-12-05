import { ogCard, OG_SIZE } from "@/components/site/ogCard";

export const size = OG_SIZE;
export const contentType = "image/png";
export const alt = "Markets";

export default function Image() {
  return ogCard("Markets", "Crypto, US stock perpetuals, commodities and India");
}
