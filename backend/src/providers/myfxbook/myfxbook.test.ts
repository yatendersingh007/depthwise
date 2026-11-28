import { afterEach, describe, expect, it } from "vitest";
import { fakeFetch, freshBudgets } from "../data/fakeFetch.js";
import { availability, SourceUnavailableError } from "../data/source.js";
import { CALENDAR_FEED, decodeEntities, itemUrl, MYFXBOOK, MyfxbookProvider, NEWS_FEED, parseCalendar, parseNews } from "./index.js";

// Shapes copied from the live feeds (2026-11-22), shortened.
const NEWS_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Streaming Forex News</title>
  <item>
    <title>U.S. Dollar Ends Roughly Flat Amid Rising Expectations On Fed Tightening</title>
    <link> /news/us-dollar-ends-roughly-flat/56806</link>
    <pubDate>Fri, 20 Nov 2026 20:59:51 +0000</pubDate>
    <description> <![CDATA[
      <p>The U.S. Dollar value ended almost flat on Friday &amp; markets waited.</p>
      <img src="https://static.mfbcdn.net/images/news/56806/desktop.webp" alt="x" width="1200">
    ]]></description>
  </item>
  <item>
    <title>Older story</title>
    <link>https://www.myfxbook.com/news/older/1</link>
    <pubDate>Thu, 19 Nov 2026 08:00:00 +0000</pubDate>
    <description><![CDATA[<p>Earlier.</p>]]></description>
  </item>
  <item>
    <title>Off-site link</title>
    <link>https://evil.example/news</link>
    <pubDate>Thu, 19 Nov 2026 09:00:00 +0000</pubDate>
    <description></description>
  </item>
</channel></rss>`;

const CAL_XML = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>Calendar Events</title>
  <item>
    <title>New Zealand Retail Sales YoY</title>
    <link>https://www.myfxbook.com/forex-economic-calendar/new-zealand/retail-sales-yoy</link>
    <pubDate>Sun, 22 Nov 2026 21:45 GMT</pubDate>
    <description>
      &#60;table&#62;&#60;tr&#62;&#60;th&#62;Time left&#60;/th&#62;&#60;th&#62;Impact&#60;/th&#62;&#60;th&#62;Previous&#60;/th&#62;&#60;th&#62;Consensus&#60;/th&#62;&#60;th&#62;Actual&#60;/th&#62;&#60;/tr&#62;
      &#60;tr&#62;&#60;td&#62;3600 seconds&#60;/td&#62;&#60;td&#62;&#60;span class=&#34;sprite sprite-common sprite-medium-impact&#34;&#62;&#60;/span&#62;&#60;/td&#62;&#60;td&#62;1.2%&#60;/td&#62;&#60;td&#62;1.5%&#60;/td&#62;&#60;td&#62;   &#60;/td&#62;&#60;/tr&#62;&#60;/table&#62;
    </description>
  </item>
  <item>
    <title>Lebanon Independence Day</title>
    <link>https://www.myfxbook.com/forex-economic-calendar/lebanon/independence-day</link>
    <pubDate>Sun, 22 Nov 2026 00:00 GMT</pubDate>
    <description>&#60;table&#62;&#60;tr&#62;&#60;th&#62;x&#60;/th&#62;&#60;/tr&#62;&#60;tr&#62;&#60;td&#62;-72704 seconds&#60;/td&#62;&#60;td&#62;&#60;span class=&#34;sprite sprite-no-impact&#34;&#62;&#60;/span&#62;&#60;/td&#62;&#60;td&#62;&#60;/td&#62;&#60;td&#62;&#60;/td&#62;&#60;td&#62;&#60;/td&#62;&#60;/tr&#62;&#60;/table&#62;</description>
  </item>
</channel></rss>`;

describe("Myfxbook RSS parsing", () => {
  it("reads news: absolute myfxbook.com links, plain-text summary, newest first, no off-site links", () => {
    const list = parseNews(NEWS_XML);
    expect(list.map((n) => n.title)).toEqual(["U.S. Dollar Ends Roughly Flat Amid Rising Expectations On Fed Tightening", "Older story"]);
    expect(list[0]).toEqual({
      title: "U.S. Dollar Ends Roughly Flat Amid Rising Expectations On Fed Tightening",
      url: "https://www.myfxbook.com/news/us-dollar-ends-roughly-flat/56806",
      publishedAt: Date.UTC(2026, 10, 20, 20, 59, 51),
      summary: "The U.S. Dollar value ended almost flat on Friday & markets waited.",
    });
  });

  it("reads calendar events: time, country, impact and the numbers, soonest first", () => {
    const list = parseCalendar(CAL_XML);
    expect(list.map((e) => e.title)).toEqual(["Lebanon Independence Day", "New Zealand Retail Sales YoY"]);
    expect(list[1]).toEqual({
      title: "New Zealand Retail Sales YoY",
      url: "https://www.myfxbook.com/forex-economic-calendar/new-zealand/retail-sales-yoy",
      at: Date.UTC(2026, 10, 22, 21, 45),
      country: "New Zealand",
      impact: "medium",
      previous: "1.2%",
      consensus: "1.5%",
      actual: null,
    });
    expect(list[0]).toMatchObject({ impact: "none", previous: null, country: "Lebanon" });
  });

  it("rejects non-RSS answers and unsafe links, and decodes entities", () => {
    expect(() => parseNews("<html>blocked</html>")).toThrow(/could not read/);
    expect(itemUrl("javascript:alert(1)")).toBeNull();
    expect(itemUrl(" /news/a/1")).toBe("https://www.myfxbook.com/news/a/1");
    expect(decodeEntities("&#60;b&#62; &amp; &#x27;q&#x27;")).toBe("<b> & 'q'");
  });
});

describe("itemUrl host check", () => {
  it("accepts the exact host and true subdomains, over https", () => {
    expect(itemUrl("https://myfxbook.com/news/a/1")).toBe("https://myfxbook.com/news/a/1");
    expect(itemUrl("https://www.myfxbook.com/news/a/1")).toBe("https://www.myfxbook.com/news/a/1");
    expect(itemUrl("https://cdn.static.myfxbook.com/x")).toBe("https://cdn.static.myfxbook.com/x");
  });

  it("rejects look-alike hosts that merely end in myfxbook.com", () => {
    expect(itemUrl("https://evilmyfxbook.com/news")).toBeNull();
    expect(itemUrl("https://attackermyfxbook.com/news")).toBeNull();
    expect(itemUrl("https://myfxbook.com.evil.com/news")).toBeNull();
    expect(itemUrl("https://myfxbook.com@evil.com/news")).toBeNull();
    expect(itemUrl("https://notmyfxbook.com")).toBeNull();
  });

  it("keeps a protocol-relative link on the Myfxbook origin and refuses plain http", () => {
    expect(itemUrl("//evil.com/x")).toBe("https://www.myfxbook.com//evil.com/x");
    expect(itemUrl("http://www.myfxbook.com/news/a/1")).toBeNull();
  });
});

describe("MyfxbookProvider", () => {
  afterEach(() => {
    delete process.env.BILLING_ENABLED;
    delete process.env.DISABLED_SOURCES;
  });

  const provider = () => {
    const fake = fakeFetch({ [NEWS_FEED]: { body: NEWS_XML }, [CALENDAR_FEED]: { body: CAL_XML } });
    return { fake, p: new MyfxbookProvider({ fetch: fake.fetch, budget: freshBudgets() }) };
  };

  it("serves both feeds and caches them", async () => {
    const { fake, p } = provider();
    expect((await p.news()).data).toHaveLength(2);
    expect((await p.calendar()).data).toHaveLength(2);
    await p.news();
    expect(fake.calls.map((c) => c.url)).toEqual([NEWS_FEED, CALENDAR_FEED]);
  });

  it("switches itself off while paid plans are live (non-commercial terms)", async () => {
    expect(availability(MYFXBOOK)).toEqual({ enabled: true });
    process.env.BILLING_ENABLED = "true";
    expect(availability(MYFXBOOK)).toEqual({ enabled: false, reason: "disabled" });
    const { fake, p } = provider();
    await expect(p.news()).rejects.toBeInstanceOf(SourceUnavailableError);
    expect(fake.calls).toHaveLength(0);
  });

  it("honours DISABLED_SOURCES", async () => {
    process.env.DISABLED_SOURCES = "myfxbook";
    const { p } = provider();
    await expect(p.calendar()).rejects.toBeInstanceOf(SourceUnavailableError);
  });
});
