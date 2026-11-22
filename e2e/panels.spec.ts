import { expect, test } from "@playwright/test";
import { legend, openApp, openDockTab, openSidebarTab } from "./helpers";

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

  test("an Indian symbol opens in the widget view, with paper trading off", async ({ page }) => {
    await page.locator(".topbar").getByRole("button", { name: "BTCUSDT", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Symbol search" });
    await search.getByRole("combobox", { name: "Search symbols" }).fill("RELIANCE");
    await search.getByRole("button", { name: /RELIANCE.*Reliance Industries/ }).click();

    const world = page.getByRole("dialog", { name: "World markets" });
    await expect(world).toBeVisible();
    await expect(world.getByRole("tab", { name: "India" })).toHaveAttribute("aria-selected", "true");
    await expect(world.getByRole("button", { name: /RELIANCE/ })).toHaveAttribute("aria-pressed", "true");
    await expect(world).toContainText("Paper trading, alerts and the AI analyst are not available for these markets.");
    // Nothing in the widget view places orders.
    await expect(world.getByRole("button", { name: /^(Buy|Sell|Place)/ })).toHaveCount(0);
    await world.getByRole("button", { name: "Close" }).click();
    await expect(world).toBeHidden();

    // The NSE symbol never became a chart (or paper trading) symbol.
    await expect(legend(page).locator(".legend-sym")).toHaveText(/^BTCUSDT/);
    await openDockTab(page, "Paper Trading");
    await expect(page.locator("#dock-panel-trading")).not.toContainText("RELIANCE");

    // A link that names an NSE symbol is not loaded on our chart either.
    await page.goto("/?symbol=NSE:RELIANCE");
    await expect(legend(page)).toBeVisible({ timeout: 90_000 });
    await expect(legend(page).locator(".legend-sym")).not.toHaveText(/NSE|RELIANCE/);
  });
});
