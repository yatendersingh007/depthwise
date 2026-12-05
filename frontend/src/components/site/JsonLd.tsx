import { jsonLdText } from "@/lib/seo";

/** One structured-data block (a JSON-LD script is data, not code: the CSP does not touch it). */
export default function JsonLd({ data }: { data: unknown }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdText(data) }} />;
}
