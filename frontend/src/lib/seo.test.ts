import { describe, expect, it } from "vitest";
import * as llms from "../app/llms.txt/route";
import robots from "../app/robots";
import sitemap from "../app/sitemap";
import { jsonLdText, pageMetadata, withBrand } from "./seo";
import { symbolDescription, symbolFaq, symbolIntro, symbolTitle } from "./seoCopy";
import { chartLink, MARKETS, marketBySlug, relatedSymbols, SEO_SYMBOLS, symbolBySlug, symbolHeading, symbolsOf } from "./seoMarkets";
import { absoluteUrl, SITE, siteUrlConfigured } from "./site";

const DASHES = /[–—]/;
/** Venue and broker names stay out of titles, descriptions and share images (plain mentions elsewhere are fine). */
const VENUES = /binance|bybit|okx|coinbase|dhan|zerodha|kraken|kucoin/i;

describe("the symbol registry", () => {
  it("has unique slugs and ids, and every slug is a plain URL part", () => {
    expect(new Set(SEO_SYMBOLS.map((s) => s.slug)).size).toBe(SEO_SYMBOLS.length);
    expect(new Set(SEO_SYMBOLS.map((s) => s.id)).size).toBe(SEO_SYMBOLS.length);
    for (const s of SEO_SYMBOLS) expect(s.slug).toMatch(/^[a-z0-9]+(-perp)?$/);
  });

  it("puts every symbol in a market that exists, and every market in the registry has symbols or is held back", () => {
    for (const s of SEO_SYMBOLS) expect(marketBySlug(s.market)).toBeDefined();
    for (const m of MARKETS) if (m.indexable) expect(symbolsOf(m.slug).length).toBeGreaterThan(0);
    expect(marketBySlug("india")?.indexable).toBe(false);
  });

  it("opens the chart with the id the app reads", () => {
    expect(chartLink("BTCUSDT")).toBe("/?symbol=BTCUSDT");
    expect(chartLink("BINANCE:BTCUSDT.P")).toBe("/?symbol=BINANCE%3ABTCUSDT.P");
    expect(symbolBySlug("btcusdt")?.id).toBe("BTCUSDT");
    expect(symbolBySlug("nvdausdt-perp")?.id).toBe("BINANCE:NVDAUSDT.P");
    expect(symbolBySlug("nope")).toBeUndefined();
  });

  it("links three other markets, the same market first", () => {
    const btc = symbolBySlug("btcusdt")!;
    const related = relatedSymbols(btc);
    expect(related).toHaveLength(3);
    expect(related.every((r) => r.slug !== btc.slug)).toBe(true);
    expect(related.every((r) => r.market === btc.market)).toBe(true);
  });
});

describe("titles, descriptions and text", () => {
  it("keeps every title under 60 characters with the brand and every description under 155", () => {
    for (const m of MARKETS) {
      expect(withBrand(m.title).length, m.slug).toBeLessThanOrEqual(60);
      expect(m.description.length, m.slug).toBeLessThanOrEqual(155);
    }
    for (const s of SEO_SYMBOLS) {
      expect(withBrand(symbolTitle(s)).length, s.slug).toBeLessThanOrEqual(60);
      expect(symbolDescription(s).length, s.slug).toBeLessThanOrEqual(155);
    }
  });

  it("gives every symbol page its own title and description", () => {
    expect(new Set(SEO_SYMBOLS.map(symbolTitle)).size).toBe(SEO_SYMBOLS.length);
    expect(new Set(SEO_SYMBOLS.map(symbolDescription)).size).toBe(SEO_SYMBOLS.length);
  });

  it("has no dashes and no venue names in anything a search result or share card can show", () => {
    const texts: string[] = [];
    for (const m of MARKETS) texts.push(m.name, m.title, m.description, ...m.intro);
    for (const s of SEO_SYMBOLS) texts.push(symbolHeading(s), symbolTitle(s), symbolDescription(s), ...symbolIntro(s), ...symbolFaq(s).flatMap((f) => [f.q, f.a]));
    texts.push(SITE.tagline, SITE.description);
    for (const t of texts) {
      expect(t, t).not.toMatch(DASHES);
      expect(t, t).not.toMatch(VENUES);
    }
  });

  it("uses Marketing's own text for a symbol when it has one", () => {
    const s = { ...SEO_SYMBOLS[0], blurb: ["Written by hand."] };
    expect(symbolIntro(s)).toEqual(["Written by hand."]);
  });

  it("says no price anywhere on a symbol page's text", () => {
    for (const s of SEO_SYMBOLS) expect(symbolIntro(s).join(" ")).not.toMatch(/\$\s?\d|\d,\d{3}/);
  });
});

describe("metadata helpers", () => {
  it("builds title, canonical, social cards and robots from one call", () => {
    const m = pageMetadata({ title: "Markets", description: "d", path: "/markets" });
    expect(m.title).toBe(`Markets | ${SITE.name}`);
    expect(m.alternates?.canonical).toBe("/markets");
    expect(m.robots).toEqual({ index: true, follow: true });
    expect(m.openGraph).toMatchObject({ title: `Markets | ${SITE.name}`, url: "/markets", siteName: SITE.name });
    expect(m.twitter).toMatchObject({ card: "summary_large_image" });
    expect(pageMetadata({ title: "x", description: "d", path: "/x", index: false }).robots).toEqual({ index: false, follow: true });
  });

  it("escapes < in structured data so it can never close the script tag", () => {
    const text = jsonLdText({ name: "</script><script>alert(1)</script>" });
    expect(text).not.toContain("<");
    expect(JSON.parse(text).name).toBe("</script><script>alert(1)</script>");
  });

  it("builds absolute urls without a trailing slash and knows a real public address", () => {
    expect(absoluteUrl("/")).toBe(SITE.url);
    expect(absoluteUrl("/markets")).toBe(`${SITE.url}/markets`);
    expect(siteUrlConfigured("https://example.com")).toBe(true);
    for (const bad of ["", "http://localhost:3000", "http://127.0.0.1:3000", "http://[::1]:3000", "http://0.0.0.0"]) expect(siteUrlConfigured(bad)).toBe(false);
  });
});

describe("robots, sitemap and llms.txt", () => {
  it("lets crawlers read the site and keeps the API, shared reports and account links out", () => {
    const r = robots();
    const rule = (Array.isArray(r.rules) ? r.rules[0] : r.rules) as { allow: string; disallow: string[] };
    expect(rule.allow).toBe("/");
    expect(rule.disallow).toEqual(expect.arrayContaining(["/api/", "/lab/report/", "/reset-password", "/verify-email"]));
    expect(r.sitemap).toBe(absoluteUrl("/sitemap.xml"));
  });

  it("lists only pages that may be indexed, once each, as absolute urls", () => {
    const urls = sitemap().map((e) => e.url);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls[0]).toBe(absoluteUrl("/"));
    expect(urls).toContain(absoluteUrl("/markets"));
    expect(urls).toContain(absoluteUrl("/symbol/btcusdt"));
    expect(urls).toContain(absoluteUrl("/markets/crypto-spot"));
    expect(urls).not.toContain(absoluteUrl("/markets/india"));
    for (const u of urls) {
      expect(u.startsWith("http")).toBe(true);
      expect(u).not.toMatch(/\/(terms|privacy|refund|pricing|contact|about|risk-disclosure|lab|api|reset-password|verify-email)(\/|$)/);
    }
    expect(urls).toHaveLength(2 + MARKETS.filter((m) => m.indexable).length + SEO_SYMBOLS.length);
  });

  it("serves a plain-text llms.txt that names the site and links to real pages", async () => {
    const res = llms.GET();
    expect(res.headers.get("content-type")).toMatch(/^text\/plain/);
    const text = await res.text();
    expect(text.startsWith(`# ${SITE.name}`)).toBe(true);
    expect(text).toContain(absoluteUrl("/markets"));
    expect(text).toContain(absoluteUrl("/sitemap.xml"));
    expect(text).not.toMatch(DASHES);
  });
});
