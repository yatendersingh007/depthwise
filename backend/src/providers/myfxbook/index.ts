import { SOURCE_LIMITS } from "../budget.js";
import { assertAvailable, budgetOf, fetchText, safeUrl, SourceCache, type Cached, type DataSourceInfo, type ProviderDeps } from "../data/source.js";
import { UpstreamError } from "../../exchanges/http.js";

/**
 * Myfxbook's public RSS feeds: forex news and upcoming economic-calendar events.
 *
 * Terms (https://www.myfxbook.com/rss): the feeds are free "for individual (non-commercial)" use and
 * "you can even embed it into your blog or website". So the source is marked `nonCommercialOnly`:
 * it switches itself off the moment paid plans go live (BILLING_ENABLED), until Myfxbook gives
 * written permission for commercial use. Every item links back to myfxbook.com, and the panel shows
 * the credit line. Article images are not copied.
 */
export const MYFXBOOK: DataSourceInfo = {
  id: "myfxbook",
  label: "Myfxbook",
  credit: { text: "Forex news and calendar: Myfxbook", url: "https://www.myfxbook.com/" },
  feed: "delayed",
  delaySec: 5 * 60,
  ttlMs: 10 * 60_000,
  budget: { name: "Myfxbook", limits: SOURCE_LIMITS.myfxbook },
  use: "Forex news headlines and upcoming economic-calendar events (RSS, non-commercial use only)",
  nonCommercialOnly: true,
};

const ORIGIN = "https://www.myfxbook.com";
export const NEWS_FEED = `${ORIGIN}/rss/latest-forex-news`;
export const CALENDAR_FEED = `${ORIGIN}/rss/forex-economic-calendar-events`;
export const MAX_ITEMS = 30;
const MAX_SUMMARY = 320;

export interface FxNewsItem {
  title: string;
  url: string;
  publishedAt: number;
  /** First paragraph of the feed's description, as plain text. */
  summary: string;
}

export type Impact = "none" | "low" | "medium" | "high";

export interface CalendarEvent {
  title: string;
  url: string;
  /** Scheduled time (ms, UTC). */
  at: number;
  /** Country slug from the event link, e.g. "united-states" → "United States". */
  country: string | null;
  impact: Impact | null;
  previous: string | null;
  consensus: string | null;
  actual: string | null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Decodes the XML/HTML entities the feeds use (named, decimal and hex). */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const stripCdata = (s: string) => s.replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "");
const textOf = (html: string) => decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

/** The raw <item> blocks of an RSS 2.0 document, each as { tag: inner text }. */
export function rssItems(xml: string): Record<string, string>[] {
  if (!/<rss[\s>]/i.test(xml)) throw new UpstreamError(MYFXBOOK.label, 502, "Myfxbook returned data we could not read");
  const items: Record<string, string>[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    const fields: Record<string, string> = {};
    for (const f of m[1].matchAll(/<([a-z]+)>([\s\S]*?)<\/\1>/gi)) fields[f[1].toLowerCase()] = f[2];
    items.push(fields);
  }
  return items;
}

/** Feed links are sometimes relative (" /news/…"): make them absolute myfxbook.com URLs. */
export function itemUrl(raw: string | undefined): string | null {
  const v = decodeEntities((raw ?? "").trim());
  if (!v) return null;
  const url = safeUrl(v.startsWith("/") ? `${ORIGIN}${v}` : v);
  if (!url) return null;
  // Only https links back to Myfxbook: the exact host or a true subdomain (dot boundary), so
  // evilmyfxbook.com and myfxbook.com.evil.com are refused.
  const u = new URL(url);
  const host = u.hostname;
  return u.protocol === "https:" && (host === "myfxbook.com" || host.endsWith(".myfxbook.com")) ? url : null;
}

/** "Fri, 20 Nov 2026 20:59:51 +0000" or "Sun, 22 Nov 2026 21:45 GMT" → ms. */
export function parseRssDate(v: string | undefined): number | null {
  const t = Date.parse((v ?? "").trim());
  return Number.isFinite(t) ? t : null;
}

export function parseNews(xml: string): FxNewsItem[] {
  const out: FxNewsItem[] = [];
  const seen = new Set<string>();
  for (const it of rssItems(xml)) {
    const title = textOf(stripCdata(it.title ?? ""));
    const url = itemUrl(it.link);
    const publishedAt = parseRssDate(it.pubdate);
    if (!title || !url || publishedAt == null || seen.has(url)) continue;
    seen.add(url);
    const desc = stripCdata(it.description ?? "");
    const para = /<p>([\s\S]*?)<\/p>/i.exec(desc)?.[1] ?? desc;
    let summary = textOf(para);
    if (summary.length > MAX_SUMMARY) summary = `${summary.slice(0, MAX_SUMMARY - 1).trimEnd()}…`;
    out.push({ title: title.slice(0, 300), url, publishedAt, summary });
    if (out.length >= MAX_ITEMS) break;
  }
  return out.sort((a, b) => b.publishedAt - a.publishedAt);
}

const IMPACTS: readonly Impact[] = ["none", "low", "medium", "high"];

/** "united-states" → "United States". */
const countryName = (slug: string) => slug.split("-").map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(" ");

export function parseCalendar(xml: string): CalendarEvent[] {
  const out: CalendarEvent[] = [];
  for (const it of rssItems(xml)) {
    const title = textOf(stripCdata(it.title ?? ""));
    const url = itemUrl(it.link);
    const at = parseRssDate(it.pubdate);
    if (!title || !url || at == null) continue;
    // The description is an escaped HTML table: Time left | Impact | Previous | Consensus | Actual.
    const table = decodeEntities(stripCdata(it.description ?? ""));
    const rows = [...table.matchAll(/<tr>([\s\S]*?)<\/tr>/gi)].map((r) => r[1]);
    const cells = rows.length > 1 ? [...rows[1].matchAll(/<td>([\s\S]*?)<\/td>/gi)].map((c) => c[1]) : [];
    const impactMatch = /sprite-(no|low|medium|high)-impact/i.exec(cells[1] ?? "");
    const impact = impactMatch ? (impactMatch[1].toLowerCase() === "no" ? "none" : (impactMatch[1].toLowerCase() as Impact)) : null;
    const cell = (i: number) => {
      const v = textOf(cells[i] ?? "");
      return v ? v.slice(0, 40) : null;
    };
    const slug = /forex-economic-calendar\/([a-z0-9-]+)\//i.exec(url)?.[1];
    out.push({
      title: title.slice(0, 200),
      url,
      at,
      country: slug ? countryName(slug) : null,
      impact: impact && IMPACTS.includes(impact) ? impact : null,
      previous: cell(2),
      consensus: cell(3),
      actual: cell(4),
    });
    if (out.length >= MAX_ITEMS) break;
  }
  return out.sort((a, b) => a.at - b.at);
}

export class MyfxbookProvider {
  readonly info = MYFXBOOK;
  private news$: SourceCache<FxNewsItem[]>;
  private calendar$: SourceCache<CalendarEvent[]>;

  constructor(private readonly deps: ProviderDeps = {}) {
    this.news$ = new SourceCache({ ttlMs: MYFXBOOK.ttlMs, maxEntries: 1, now: deps.now });
    this.calendar$ = new SourceCache({ ttlMs: MYFXBOOK.ttlMs, maxEntries: 1, now: deps.now });
  }

  private load(url: string): Promise<string> {
    return fetchText(MYFXBOOK.label, url, { fetch: this.deps.fetch, now: this.deps.now, budget: budgetOf(MYFXBOOK, this.deps), timeoutMs: 15_000 });
  }

  async news(): Promise<Cached<FxNewsItem[]>> {
    assertAvailable(MYFXBOOK);
    return this.news$.get("news", async () => {
      const list = parseNews(await this.load(NEWS_FEED));
      return { data: list, asOf: list[0]?.publishedAt };
    });
  }

  async calendar(): Promise<Cached<CalendarEvent[]>> {
    assertAvailable(MYFXBOOK);
    return this.calendar$.get("calendar", async () => {
      const list = parseCalendar(await this.load(CALENDAR_FEED));
      return { data: list };
    });
  }
}
