import { MARKETS } from "@/lib/seoMarkets";
import { absoluteUrl, SITE } from "@/lib/site";

export const dynamic = "force-static";

/** /llms.txt: a plain-text description of the site for language-model crawlers (https://llmstxt.org). */
export function GET() {
  const lines = [
    `# ${SITE.name}`,
    "",
    `> ${SITE.description}`,
    "",
    `${SITE.name} is a web charting platform. Charts, indicators and drawing tools work without an account; an account syncs layouts, alerts and watchlists. It shows market data and tools for analysis and gives no investment advice.`,
    "",
    "## Pages",
    "",
    `- [Home and chart](${absoluteUrl("/")}): the charting app`,
    `- [Markets](${absoluteUrl("/markets")}): every market that can be charted`,
    ...MARKETS.filter((m) => m.indexable).map((m) => `- [${m.name}](${absoluteUrl(`/markets/${m.slug}`)}): ${m.description}`),
    `- [Pricing](${absoluteUrl("/pricing")})`,
    `- [Contact](${absoluteUrl("/contact")})`,
    "",
    "## Notes",
    "",
    "- Public pages show no live prices; the chart streams live data.",
    `- The sitemap is at ${absoluteUrl("/sitemap.xml")}.`,
    "",
  ];
  return new Response(lines.join("\n"), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=3600" } });
}
