import { expect, test, type Page } from "@playwright/test";
import { priceAt } from "./fakeBinance/data";
import { FAKE_AI_REPLY } from "./fakeProviders";
import { cell, legend, openApp, openDockTab, openSidebarTab, uniqueEmail, waitForMail } from "./helpers";

/**
 * Core flows, start to finish, on the fixture market (E2E_BINANCE=fixture): a paper trade, a price alert
 * that fires on a streamed tick, the Live Trading panel's spot-only gate and an Ask AI answer from the fake
 * model. No real order, payment or model is involved: paper orders are simulated in the browser and the AI
 * answer comes from e2e/fakeBinance/server.ts (see playwright.config.ts for how the backend is pointed at it).
 */

const PASSWORD = "e2e correct horse 1";

/** Registers a fresh account through the sign-in dialog; leaves the page signed in. */
async function signUp(page: Page, tag: string) {
  const email = uniqueEmail(tag);
  await page.locator(".topbar").getByRole("button", { name: "Sign in" }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Continue as guest" }) });
  await dialog.getByRole("button", { name: "Create a free account" }).click();
  await dialog.getByLabel("Display name").fill("E2E Flows");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await dialog.getByLabel(/I agree to the/).check();
  await dialog.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator(".topbar").getByRole("button", { name: /^Account: E2E Flows/ })).toBeVisible({ timeout: 30_000 });
  return email;
}

test.describe("core flows", () => {
  test("paper trading: buy at market, see the position, close it", async ({ page }) => {
    await openApp(page);
    await openDockTab(page, "Paper Trading");
    const paper = page.getByRole("region", { name: "Paper trading" });
    const ticket = paper.locator("form.ticket");
    // The ticket shows the live price once the ticker stream has delivered one.
    await expect(ticket.locator(".ticket-head .muted")).not.toHaveText("--", { timeout: 60_000 });

    await ticket.getByLabel("Quantity").fill("0.01");
    const buy = ticket.getByRole("button", { name: "Buy 0.01 BTC at market" });
    await expect(buy).toBeEnabled();
    await buy.click();
    await expect(ticket.getByRole("alert")).toHaveCount(0);

    // The position is open: a long BTCUSDT row, and it is counted in the tab.
    const tabs = paper.getByRole("tablist", { name: "Paper account" });
    await expect(tabs.getByRole("tab", { name: "Positions (1)" })).toBeVisible();
    const row = paper.locator(".trades tbody tr").filter({ hasText: "BTCUSDT" });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText("Long");
    await expect(row).toContainText("0.01");
    // The balance paid for it (a market buy plus its fee leaves less than the starting 100,000).
    const balance = paper.locator(".account .stat").filter({ hasText: "Available" }).locator("b");
    await expect(balance).not.toHaveText("100,000.00");

    // Close it at market: no position is left and both fills are in the history.
    await row.getByRole("button", { name: "Close", exact: true }).click();
    await expect(paper.getByText("No open positions.")).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "Positions (0)" })).toBeVisible();
    await expect(tabs.getByRole("tab", { name: "History (2)" })).toBeVisible();
    await tabs.getByRole("tab", { name: "History (2)" }).click();
    const fills = paper.locator(".trades tbody tr");
    await expect(fills).toHaveCount(2);
    await expect(fills.filter({ hasText: "Market" })).toHaveCount(1);
    await expect(fills.filter({ hasText: "Closed" })).toHaveCount(1);
  });

  test("a device price alert fires on a streamed tick and shows a toast", async ({ page }) => {
    await openApp(page);
    await openSidebarTab(page, /^Alerts/);
    const form = page.locator("form.alert-form");
    await expect(form).toContainText("Price alert for BTCUSDT");
    await expect(form.getByRole("button", { name: "+5%" })).toBeEnabled(); // a live price has arrived
    const tab = page.getByRole("tablist", { name: "Sidebar" }).getByRole("tab", { name: /^Alerts/ });

    // The fake market is a pure function of the clock (e2e/fakeBinance/data.ts), so the spec can say where the price is
    // going: find the first moment from 3 s on that it is 0.01% (about 10 USDT) away from now, and put the level half
    // way there. Half way leaves 5 USDT of room for the second or so it takes to submit the form.
    const t0 = Date.now();
    const p0 = priceAt("BTCUSDT", t0);
    let level: number | null = null;
    for (let ms = 3_000; ms <= 120_000 && level == null; ms += 250) {
      const p = priceAt("BTCUSDT", t0 + ms);
      if (Math.abs(p - p0) >= p0 * 0.0001) level = (p0 + p) / 2;
    }
    expect(level, "the fixture price must move enough to cross a level").not.toBeNull();
    await form.locator("#alerts-quick-add-level").fill(level!.toFixed(2));
    await form.getByRole("button", { name: "Add", exact: true }).click();
    await expect(tab).toHaveText(/Alerts\s*1/);

    // It fires on a tick that crosses the level: a toast.
    const toast = page.locator(".toasts .toast-alert");
    await expect(toast).toBeVisible({ timeout: 60_000 });
    await expect(toast).toContainText(/BTCUSDT (rose|fell) to/);
    await expect(toast).toContainText("Last price");
    // The Alerts tab's unseen-firing badge counts it, and the panel lists it.
    await expect(tab).toContainText("1 new firing");
    await expect(page.locator("#side-panel-alerts")).toContainText("BTCUSDT");
  });

  test("Live Trading says it works on Binance spot pairs only when the chart is on a perpetual", async ({ page }) => {
    // Start on BTCUSDT perpetual futures (the fake serves the futures venue too). A saved workspace is how a chart
    // is put on a perp: /?symbol= takes plain spot pairs only.
    await page.addInitScript(() => {
      if (sessionStorage.getItem("e2e-seeded")) return;
      sessionStorage.setItem("e2e-seeded", "1");
      localStorage.setItem(
        "tradeview:v1",
        JSON.stringify({ charts: [{ symbol: "BINANCE:BTCUSDT.P", interval: "1h", indicators: [], chartType: "candles", scale: "normal" }], layout: "1", active: 0 }),
      );
    });
    await openApp(page);
    await expect(legend(page).locator(".legend-sym")).toHaveText(/BTCUSDT/);
    await openDockTab(page, "Live Trading");
    const gate = page.getByTestId("live-spot-only");
    await expect(gate).toContainText("Live trading works on Binance spot pairs only");
    // No ticket, no sign-in or connect prompt: the gate comes before any account state.
    await expect(page.getByRole("button", { name: "Connect exchange" })).toHaveCount(0);
    await expect(page.getByText("Trade on Binance from the chart")).toHaveCount(0);
  });

  test("Live Trading on a spot pair has no spot-only gate (signed out it asks to sign in)", async ({ page }) => {
    await openApp(page);
    await openDockTab(page, "Live Trading");
    await expect(page.getByText("Trade on Binance from the chart")).toBeVisible();
    await expect(page.getByTestId("live-spot-only")).toHaveCount(0);
  });

  test("Ask AI answers a question from the fake model", async ({ page, request }) => {
    await openApp(page);
    const started = Date.now();
    const email = await signUp(page, "ai");
    await openSidebarTab(page, /^AI/);
    const panel = page.locator("[data-ai-panel]");
    await expect(panel.getByTestId("ai-unavailable")).toHaveCount(0);
    const box = panel.getByRole("textbox", { name: "Message the AI analyst" });

    // The free request needs a confirmed email: until then the panel asks for it and the composer stays shut.
    await expect(panel.getByTestId("ai-confirm-email")).toBeVisible();
    await expect(box).toBeDisabled();
    const confirm = await waitForMail(request, email, /confirm/i, started - 1000);
    await page.goto(confirm.link!);
    await expect(page.getByRole("heading", { name: "Email confirmed" })).toBeVisible();

    await openApp(page);
    // The sidebar may come back on the AI tab after the reload; only click it when it is not already open.
    const aiTab = page.getByRole("tablist", { name: "Sidebar" }).getByRole("tab", { name: /^AI/ });
    if ((await aiTab.getAttribute("aria-selected")) !== "true") await openSidebarTab(page, /^AI/);
    await expect(panel.getByTestId("ai-confirm-email")).toHaveCount(0);
    await expect(box).toBeEnabled();
    await box.fill("What is the chart doing?");
    await panel.getByRole("button", { name: "Send", exact: true }).click();

    // The question is in the conversation and so is the fixed answer streamed back through the backend.
    const log = panel.getByRole("log", { name: "Conversation" });
    await expect(log).toContainText("What is the chart doing?");
    await expect(log).toContainText(FAKE_AI_REPLY, { timeout: 60_000 });
    await expect(panel.getByRole("group", { name: "This answer" })).toBeVisible();
    await expect(cell(page)).toBeVisible();
  });
});
