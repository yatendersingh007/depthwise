import { expect, test, type Page, type Route } from "@playwright/test";
import { cell, legend, openApp, openDockTab } from "./helpers";

/**
 * Indian markets (DHAN:) for a visitor the server doesn't serve them to. The Dhan endpoints are
 * stubbed in the browser (CI has no Dhan login and may have no network): the search answers from a
 * fixed row, and every data call answers 401 auth_required, as the real server does when signed out.
 * Nothing here reaches Dhan.
 */

const RELIANCE = {
  symbol: "DHAN:RELIANCE",
  baseAsset: "RELIANCE",
  quoteAsset: "INR",
  name: "Reliance Industries",
  native: "NSE_EQ:2885",
  assetClass: "stock",
  currency: "INR",
  tickSize: 0.1,
  timezone: "Asia/Kolkata",
  calendarId: "XNSE",
};

const refused = (route: Route) =>
  route.fulfill({
    status: 401,
    contentType: "application/json",
    body: JSON.stringify({ code: "auth_required", error: "Sign in to see Indian market data", broker: "dhan" }),
  });

/** True when a request URL names a DHAN symbol (encoded or not). */
const namesDhan = (url: string) => decodeURIComponent(url).includes("DHAN:");

async function stubDhan(page: Page) {
  await page.route("**/api/brokers/dhan/status", (route) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({ connected: false, mode: null, clientId: null, dataPlan: null, dataValidity: null, tokenValidity: null, tokenExpiresAt: null, publicFeed: false, error: null, errorCode: null }),
    }),
  );
  await page.route(/\/api\/symbols\?.*exchange=dhan/, (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify([RELIANCE]) }));
  await page.route(/\/api\/instrument\?/, (route) =>
    namesDhan(route.request().url())
      ? route.fulfill({ contentType: "application/json", body: JSON.stringify({ ...RELIANCE, id: RELIANCE.symbol, exchange: "dhan", market: "spot", symbol: "RELIANCE" }) })
      : route.fallback(),
  );
  for (const path of [/\/api\/klines\?/, /\/api\/tickers\?/, /\/api\/depth\?/]) {
    await page.route(path, (route) => (namesDhan(route.request().url()) && !/BTCUSDT|ETHUSDT/.test(route.request().url()) ? refused(route) : route.fallback()));
  }
}

test.describe("Indian markets without access", () => {
  test("search India, open a symbol, and see the quiet not-available state", async ({ page }) => {
    await stubDhan(page);
    await openApp(page);
    const klineCalls: string[] = [];
    page.on("request", (r) => {
      if (/\/api\/klines\?/.test(r.url()) && namesDhan(r.url())) klineCalls.push(r.url());
    });

    // The India tab of symbol search: popular markets first, then a server-side search.
    await page.locator(".topbar").getByRole("button", { name: "BTCUSDT", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Symbol search" });
    const india = search.getByRole("group", { name: "Asset class" }).getByRole("button", { name: "India" });
    await india.click();
    await expect(india).toHaveAttribute("aria-pressed", "true");
    await expect(search.getByRole("option", { name: /^NIFTY, Nifty 50, NSE Index/ })).toBeVisible();
    await search.getByRole("combobox", { name: "Search symbols" }).fill("reli");
    const row = search.getByRole("option", { name: /^RELIANCE, Reliance Industries, NSE Stock/ });
    await expect(row).toBeVisible();
    await row.click();
    await expect(search).toBeHidden();

    // The chart shows one quiet message with Sign in (signed out), no raw error and no connect wording.
    const state = cell(page).getByTestId("india-unavailable");
    await expect(state).toBeVisible();
    await expect(state).toContainText("Indian market data isn't available right now");
    await expect(state.getByRole("button", { name: "Sign in" })).toBeVisible();
    await expect(cell(page)).not.toContainText(/connect|Failed to load/i);
    await expect(legend(page)).toHaveCount(0);

    // Dhan serves 4H (built from its 60-minute bars, aligned to the session): the button is live.
    const tf = page.getByRole("group", { name: "Timeframe" });
    await expect(tf.getByRole("button", { name: "4H" })).toBeEnabled();
    await expect(tf.getByRole("button", { name: "1H" })).toBeEnabled();

    // Charts only: paper trading refuses the symbol.
    await openDockTab(page, "Paper Trading");
    await expect(page.getByTestId("paper-charts-only")).toContainText("Not available for Indian market data");

    // No retry loop: the refused history was asked for once.
    // Deliberate negative wait: a retry loop would fire again within a second or two, so let that window pass before counting.
    await page.waitForTimeout(1500);
    expect(klineCalls.length).toBeLessThanOrEqual(1);

    // Sign in opens the sign-in dialog.
    await state.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("dialog").filter({ hasText: /sign in/i }).first()).toBeVisible();
  });
});
