import { expect, test, type Page } from "@playwright/test";
import { legend, openApp, openDockTab, openSidebarTab } from "./helpers";

/**
 * US stock perpetuals are served by Binance futures (fapi.binance.com), which refuses GitHub's
 * US-hosted runners with HTTP 451, so the US stocks tab lists nothing there. Answer the panel's
 * listing and ticker calls in the browser from this fixed tape: the panel test then needs no live
 * venue and no region-dependent backend route.
 */
const US_EQUITIES: readonly (readonly [code: string, name: string])[] = [
  ["NVDA", "NVIDIA"], ["TSLA", "Tesla"], ["AAPL", "Apple"], ["MSFT", "Microsoft"], ["AMZN", "Amazon"],
  ["GOOGL", "Alphabet"], ["META", "Meta"], ["SPY", "SPDR S&P 500"], ["QQQ", "Invesco QQQ"], ["AMD", "AMD"],
  ["PLTR", "Palantir"], ["COIN", "Coinbase"], ["MSTR", "MicroStrategy"], ["AVGO", "Broadcom"], ["NFLX", "Netflix"],
  ["ORCL", "Oracle"], ["CRM", "Salesforce"], ["ADBE", "Adobe"], ["INTC", "Intel"], ["MU", "Micron"],
  ["QCOM", "Qualcomm"], ["TXN", "Texas Instruments"], ["AMAT", "Applied Materials"], ["LRCX", "Lam Research"], ["KO", "Coca-Cola"],
  ["PEP", "PepsiCo"], ["MCD", "McDonald's"], ["NKE", "Nike"], ["DIS", "Disney"], ["JPM", "JPMorgan"],
  ["BAC", "Bank of America"], ["WFC", "Wells Fargo"], ["GS", "Goldman Sachs"], ["MS", "Morgan Stanley"], ["V", "Visa"],
  ["MA", "Mastercard"], ["PYPL", "PayPal"], ["SHOP", "Shopify"], ["UBER", "Uber"], ["ABNB", "Airbnb"],
  ["BA", "Boeing"], ["CAT", "Caterpillar"], ["GE", "GE Aerospace"], ["XOM", "Exxon Mobil"], ["CVX", "Chevron"],
  ["PFE", "Pfizer"], ["MRK", "Merck"], ["LLY", "Eli Lilly"], ["UNH", "UnitedHealth"], ["TMO", "Thermo Fisher"],
  ["ABBV", "AbbVie"], ["WMT", "Walmart"], ["COST", "Costco"], ["TGT", "Target"], ["HD", "Home Depot"],
  ["LOW", "Lowe's"], ["SBUX", "Starbucks"], ["JNJ", "Johnson & Johnson"], ["ADP", "ADP"],
];

const US_STOCK_SYMBOLS = US_EQUITIES.map(([code, name]) => ({
  symbol: `BINANCE:${code}USDT.P`,
  baseAsset: code,
  quoteAsset: "USDT",
  name: `${name} perpetual`,
  assetClass: code === "SPY" || code === "QQQ" ? "etf" : "stock",
  currency: "USD",
  tickSize: 0.01,
  timezone: "America/New_York",
  calendarId: "24x7",
}));

const US_STOCK_TICKERS = US_EQUITIES.map(([code], i) => ({
  symbol: `BINANCE:${code}USDT.P`,
  price: 40 + i * 3.25,
  open: 40 + i * 3.25,
  high: 41 + i * 3.25,
  low: 39 + i * 3.25,
  changePct: ((i % 9) - 4) / 10,
  quoteVolume: 9_000_000 - i * 100_000,
}));

/** Serve the US perpetual listing (and its tickers) from the fixed tape above. Call before opening. */
async function mockUsStockPerpetuals(page: Page) {
  await page.route("**/api/symbols?*", (route) => {
    const p = new URL(route.request().url()).searchParams;
    const wholeTape = p.get("market") === "perp" && p.get("quote") === "USDT" && !p.get("q") && !p.get("compact");
    return wholeTape ? route.fulfill({ json: US_STOCK_SYMBOLS }) : route.fallback();
  });
  await page.route("**/api/tickers?*", (route) => {
    const wanted = new Set((new URL(route.request().url()).searchParams.get("symbols") ?? "").split(","));
    const rows = US_STOCK_TICKERS.filter((t) => wanted.has(t.symbol));
    return rows.length ? route.fulfill({ json: rows }) : route.fallback();
  });
}

test.describe("panels", () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test("a guest creates a price alert", async ({ page }) => {
    await openSidebarTab(page, /^Alerts/);
    const form = page.locator("form.alert-form");
    await expect(form).toContainText("Price alert for BTCUSDT");
    await expect(form).toContainText("Checked while this page is open");
    // Wait for the live price, then set the level 5% above it.
    await expect(form.getByRole("button", { name: "+5%" })).toBeEnabled();
    await form.getByRole("button", { name: "+5%" }).click();
    const level = Number(await form.locator("#alerts-quick-add-level").inputValue());
    expect(level).toBeGreaterThan(0);
    await form.getByRole("button", { name: "Add", exact: true }).click();

    const tab = page.getByRole("tablist", { name: "Sidebar" }).getByRole("tab", { name: /^Alerts/ });
    await expect(tab).toHaveText(/Alerts\s*1/);
    await expect(page.locator("#side-panel-alerts")).toContainText("BTCUSDT");
    // The armed level is drawn on the chart's price scale as well (survives a reload for guests).
    await page.reload();
    await expect(legend(page)).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole("tablist", { name: "Sidebar" }).getByRole("tab", { name: /^Alerts/ })).toHaveText(/Alerts\s*1/);
  });

  test("screener runs a scan and switches the column set", async ({ page }) => {
    await openDockTab(page, "Screener");
    const results = page.getByRole("region", { name: "Screener results" });
    await expect(results).toBeVisible();
    // Rows arrive from the backend's Binance snapshot.
    const rows = results.locator("tbody tr");
    await expect(rows.first()).toBeVisible({ timeout: 60_000 });

    await results.getByRole("button", { name: /^Scan: All pairs/ }).click();
    const scans = page.getByRole("dialog", { name: "Scans" });
    await scans.getByText("Top gainers", { exact: true }).click();
    await expect(results.getByRole("button", { name: /^Scan: Top gainers/ })).toBeVisible();
    await expect(results.getByRole("list", { name: "Active conditions" })).toBeVisible();
    await expect(results.getByLabel(/pairs pass$/)).toBeVisible();

    const sets = results.getByRole("group", { name: "Column set" });
    const header = (name: string) => results.getByRole("columnheader", { name, exact: true });
    await sets.getByRole("button", { name: "Momentum" }).click();
    await expect(sets.getByRole("button", { name: "Momentum" })).toHaveAttribute("aria-pressed", "true");
    await expect(header("RSI 1h")).toBeVisible();
    await expect(header("Volat.")).toHaveCount(0);
    await sets.getByRole("button", { name: "Volatility" }).click();
    await expect(sets.getByRole("button", { name: "Volatility" })).toHaveAttribute("aria-pressed", "true");
    await expect(sets.getByRole("button", { name: "Momentum" })).toHaveAttribute("aria-pressed", "false");
    await expect(header("Volat.")).toBeVisible();
    await expect(header("RSI 1h")).toHaveCount(0);
    await expect(rows.first()).toBeVisible();
  });

  test("Strategy Lab shows no scorecard before Run, and its long metric names are not cut off", async ({ page }) => {
    await openDockTab(page, "Strategy Lab");
    const lab = page.getByRole("region", { name: "Strategy Lab" });
    await expect(lab).toBeVisible();
    await expect(lab.getByText("No backtest yet")).toBeVisible();
    // The old auto-run fired about half a second after opening: give it time to (not) happen.
    // Deliberate negative wait: asserts the scorecard never appears, so time must pass; there is no state to wait for.
    await page.waitForTimeout(1500);
    await expect(lab.getByText("No backtest yet")).toBeVisible();
    await expect(lab.locator(".lab-stats")).toHaveCount(0);

    await lab.getByRole("button", { name: "Run", exact: true }).click();
    await expect(lab.locator(".lab-stats").first()).toBeVisible({ timeout: 60_000 });
    const drawdown = lab.locator(".lab-stats dt > span:first-child").filter({ hasText: /^Max drawdown$/i }).first();
    await expect(drawdown).toBeVisible();
    const cut = await lab.locator(".lab-stats dt > span:first-child").evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1).map((el) => el.textContent));
    expect(cut, "metric names clipped").toEqual([]);

    // Leaving the tab and coming back keeps the result (the chart's markers are cleared and restored with it).
    await openDockTab(page, "Paper Trading");
    await openDockTab(page, "Strategy Lab");
    await expect(lab.locator(".lab-stats").first()).toBeVisible();
  });

  test("Ask AI tells users it is unavailable, without developer instructions", async ({ page }) => {
    // The fixture-mode backend has a fake model configured (playwright.config.ts, used by flows.spec.ts), so the
    // "not configured" answer is stubbed here: this test is about what a user reads when the analyst is off.
    await page.route("**/api/ai/status", (route) => route.fulfill({ json: { enabled: false, signedIn: false, credits: null, byok: null } }));
    await page.reload();
    await expect(legend(page)).toBeVisible({ timeout: 90_000 });
    await openSidebarTab(page, /^AI/);
    const note = page.getByTestId("ai-unavailable");
    await expect(note).toContainText("Ask AI isn\u2019t available right now.");
    await expect(page.locator("body")).not.toContainText(/ANTHROPIC_API_KEY|backend environment/);
  });

  test("Strategy Lab runs a backtest and shows the trade log", async ({ page }) => {
    await openDockTab(page, "Strategy Lab");
    const lab = page.getByRole("region", { name: "Strategy Lab" });
    await expect(lab).toBeVisible();
    await lab.getByRole("button", { name: "Run", exact: true }).click();
    const views = lab.getByRole("tablist", { name: "Strategy Lab views" });
    const log = views.getByRole("tab", { name: /^Trade log \(/ });
    await expect(log).toBeVisible({ timeout: 60_000 });
    await expect(lab.locator(".tester-range")).toContainText("bars");
    await log.click();
    const table = lab.locator("table").filter({ has: page.locator("caption", { hasText: /^Trade log/ }) });
    const empty = lab.getByText("No trades in this range");
    await expect(table.or(empty)).toBeVisible();
    const count = Number(/\(([\d,]+)\)/.exec((await log.textContent()) ?? "")?.[1].replace(/,/g, "") ?? "0");
    if (count > 0) await expect(table.getByRole("row", { name: /^Trade \d+/ }).first()).toBeVisible();
  });

  test("the Markets panel browses US stock perpetuals, sorts, stars and opens a row", async ({ page }) => {
    await mockUsStockPerpetuals(page);
    await openSidebarTab(page, /^Markets/);
    const panel = page.locator("#side-panel-markets");
    const cats = panel.getByRole("tablist", { name: "Market categories" });
    await cats.getByRole("tab", { name: "US perps" }).click();
    const list = panel.getByRole("list", { name: /US stock and ETF perpetuals/ });
    const nvda = list.getByRole("listitem").filter({ hasText: /^.?NVDA/ });
    await expect(nvda).toBeVisible({ timeout: 30_000 });
    await expect(nvda).toContainText("NVIDIA perpetual");
    // Long lists are windowed: far fewer rows in the DOM than the list holds.
    const setSize = Number(await list.getByRole("listitem").first().getAttribute("aria-setsize"));
    expect(setSize).toBeGreaterThan(50);
    expect(await list.getByRole("listitem").count()).toBeLessThan(setSize);

    // Search narrows the list; the header sorts it.
    await panel.getByRole("searchbox").fill("nvda");
    await expect(list.getByRole("listitem").first()).toContainText("NVDA");
    await panel.getByRole("button", { name: /^Sort by name/ }).click();
    await expect(panel.getByRole("button", { name: "Sort by name, ascending" })).toBeVisible();

    // Star it, then find it in the watchlist; picking it puts it on the chart.
    await nvda.getByRole("button", { name: "Add NVDA to watchlist" }).click();
    await expect(nvda.getByRole("button", { name: "Remove NVDA from watchlist" })).toHaveAttribute("aria-pressed", "true");
    await nvda.getByRole("button", { name: /^NVDA/ }).click();
    await expect(legend(page).locator(".legend-sym")).toHaveText(/NVDA/, { timeout: 30_000 });
    await panel.getByRole("searchbox").fill("");
    await cats.getByRole("tab", { name: "Watchlist" }).click();
    await expect(panel.locator(".wl-row").filter({ hasText: "NVDA" })).toBeVisible();
  });

  test("the Markets category strip reaches F&O and hints at hidden tabs; a chip goes back to All on a new category", async ({ page }) => {
    await mockUsStockPerpetuals(page);
    await openSidebarTab(page, /^Markets/);
    const panel = page.locator("#side-panel-markets");
    const cats = panel.getByRole("tablist", { name: "Market categories" });
    const chips = panel.getByRole("group", { name: "Show" });

    // The tabs do not all fit: the strip scrolls, and the edge that hides more is faded.
    await cats.getByRole("tab", { name: "US perps" }).click();
    expect(await cats.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    await expect(cats).toHaveAttribute("data-fade", /^(start|end|both)$/);

    // A Gainers chip is for the list it was chosen on.
    await chips.getByRole("button", { name: "Gainers" }).click();
    await expect(chips.getByRole("button", { name: "Gainers" })).toHaveAttribute("aria-pressed", "true");
    await cats.getByRole("tab", { name: "Commodities" }).click();
    await expect(chips.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    await expect(chips.getByRole("button", { name: "Gainers" })).toHaveAttribute("aria-pressed", "false");

    // F&O is the last tab: the keyboard gets there and scrolls it fully into the strip.
    await cats.getByRole("tab", { name: "Commodities" }).focus();
    await page.keyboard.press("End");
    const fno = cats.getByRole("tab", { name: "F&O" });
    await expect(fno).toHaveAttribute("aria-selected", "true");
    const inside = async () => {
      const [t, strip] = await Promise.all([fno.boundingBox(), cats.boundingBox()]);
      return !!t && !!strip && t.x >= strip.x - 1 && t.x + t.width <= strip.x + strip.width + 1;
    };
    await expect.poll(inside).toBe(true);
    // The first tabs are scrolled out now, and the strip says so at its start.
    await expect(cats).toHaveAttribute("data-fade", /^(start|both)$/);
    // Home comes back to the Watchlist at the other end.
    await page.keyboard.press("Home");
    await expect(cats.getByRole("tab", { name: "Watchlist" })).toHaveAttribute("aria-selected", "true");
  });

  test("a link naming a venue we do not serve (NSE:) never becomes a chart symbol", async ({ page }) => {
    await page.goto("/?symbol=NSE:RELIANCE");
    await expect(legend(page)).toBeVisible({ timeout: 90_000 });
    await expect(legend(page).locator(".legend-sym")).not.toHaveText(/NSE|RELIANCE/);
  });
});
