import type { Metadata } from "next";
import SharedReport from "@/features/strategy-lab/SharedReport";

// Shared Strategy Lab reports: public to anyone with the link, but kept out of search results.
export const metadata: Metadata = {
  title: "Shared backtest · TradeView",
  robots: { index: false, follow: false },
};

export default async function SharedReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <SharedReport id={id} />;
}
