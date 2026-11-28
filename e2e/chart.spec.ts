import { expect, test } from "@playwright/test";
import { cell, chartBox, legend, legendFeedBadge, openApp } from "./helpers";

test.describe("chart", () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test("loads with a LIVE badge and no footer credits or chart logo", async ({ page }) => {
    await expect(legend(page)).toContainText("BTCUSDT");
    await expect(legendFeedBadge(page)).toContainText("LIVE");
    // Header quote carries its own freshness badge too.
    await expect(page.locator(".topbar .quote [data-feed-badge]")).toContainText("LIVE");

    await expect(page.locator(".attribution")).toHaveCount(0);
    await expect(page.locator(".pane-credit")).toHaveCount(0);
    await expect(page.locator('a[href*="tradingview.com"]')).toHaveCount(0);
  });

  test("switches timeframe", async ({ page }) => {
    const tf = page.getByRole("group", { name: "Timeframe" });
    await expect(tf.getByRole("button", { name: "1H" })).toHaveAttribute("aria-pressed", "true");
    await tf.getByRole("button", { name: "4H" }).click();
    await expect(tf.getByRole("button", { name: "4H" })).toHaveAttribute("aria-pressed", "true");
    await expect(tf.getByRole("button", { name: "1H" })).toHaveAttribute("aria-pressed", "false");
    await expect(legend(page).locator(".legend-sym")).toHaveText(/BTCUSDT · 4H/);
    // The new history loads and keeps streaming.
    await expect(legendFeedBadge(page)).toContainText("LIVE");
    await tf.getByRole("button", { name: "15m" }).click();
    await expect(legend(page).locator(".legend-sym")).toHaveText(/BTCUSDT · 15m/i);
  });

  test("adds an indicator with the keyboard only", async ({ page }) => {
    const rows = cell(page).getByRole("list", { name: /^Indicators/ }).getByRole("listitem");
    const before = await rows.count();
    // Shift+I opens the picker on the focused chart; focus lands in the search box.
    await cell(page).locator(".chart").click({ position: { x: 200, y: 200 } });
    await page.keyboard.press("Shift+I");
    const search = page.getByRole("searchbox", { name: "Search indicators" });
    await expect(search).toBeFocused();
    await page.keyboard.type("macd");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.locator("p.ix-note")).toContainText("Added MACD");
    await page.keyboard.press("Escape");
    await expect(search).toBeHidden();
    await expect(rows).toHaveCount(before + 1);
    await expect(cell(page).getByRole("button", { name: /^MACD/ }).first()).toBeVisible();
  });

  test("draws a trend line, then undoes and redoes it", async ({ page }) => {
    const tools = page.getByRole("group", { name: "Drawing tools" });
    const drawingsTab = page.getByRole("tablist", { name: "Sidebar" }).getByRole("tab", { name: /^Drawings/ });
    await expect(drawingsTab).toHaveText(/Drawings\s*0/);

    await tools.getByRole("button", { name: "Lines: Trend line" }).click();
    const box = await chartBox(page);
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.3);
    await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.45);
    await expect(drawingsTab).toHaveText(/Drawings\s*1/);

    const undo = tools.getByRole("button", { name: "Undo" });
    const redo = tools.getByRole("button", { name: "Redo" });
    await expect(undo).toBeEnabled();
    await undo.click();
    await expect(drawingsTab).toHaveText(/Drawings\s*0/);
    await expect(redo).toBeEnabled();
    await redo.click();
    await expect(drawingsTab).toHaveText(/Drawings\s*1/);
  });

  test("Rewind's start time is a 24-hour field and Escape exits Rewind", async ({ page }) => {
    await page.locator(".topbar").getByRole("button", { name: "Rewind", exact: true }).click();
    const picker = page.getByRole("region", { name: "Rewind: pick a start" });
    await expect(picker).toBeVisible();
    // A text field with an explicit HH:MM format (not the browser's 12-hour picker), in the axis's zone.
    const time = picker.getByLabel(/^Start time \(24-hour HH:MM, UTC/);
    await expect(time).toHaveAttribute("type", "text");
    await expect(time).toHaveAttribute("placeholder", "HH:MM");
    const day = picker.getByLabel("Start date (YYYY-MM-DD, UTC)");
    await expect(day).toHaveAttribute("type", "text");
    const start = picker.getByRole("button", { name: "Start" });
    // A day the pattern accepts but the calendar does not, a blank day, or a future day never starts.
    await day.fill("2025-02-30");
    await expect(day).toHaveAttribute("aria-invalid", "true");
    await expect(start).toBeDisabled();
    await day.fill("   ");
    await expect(start).toBeDisabled();
    await day.fill("2999-01-01");
    await expect(day).toHaveAttribute("aria-invalid", "true");
    await expect(start).toBeDisabled();
    await day.fill("2025-06-15");
    await expect(start).toBeEnabled();
    await time.fill("2:05 PM");
    await expect(time).toHaveAttribute("aria-invalid", "true");
    await expect(start).toBeDisabled();
    await time.fill("14:05");
    await expect(start).toBeEnabled();
    // Escape from a start field cancels the rewind, and from the chart too once one is running.
    await time.press("Escape");
    await expect(picker).toBeHidden();

    await page.locator(".topbar").getByRole("button", { name: "Rewind", exact: true }).click();
    await page.getByRole("region", { name: "Rewind: pick a start" }).getByRole("group", { name: "Start bars back" }).getByRole("button").first().click();
    const controls = page.getByRole("region", { name: "Rewind controls" });
    await expect(controls).toBeVisible({ timeout: 30_000 });
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await page.keyboard.press("Escape");
    const results = page.getByRole("dialog").filter({ hasText: /Rewind results|Fills used replayed prices/ });
    if (await results.isVisible().catch(() => false)) await page.keyboard.press("Escape");
    await expect(controls).toBeHidden();
    await expect(cell(page)).not.toHaveAttribute("data-rewind", "true");
  });

  test("Rewind starts, steps and exits back to live", async ({ page }) => {
    await expect(legendFeedBadge(page)).toContainText("LIVE");
    await page.locator(".topbar").getByRole("button", { name: "Rewind", exact: true }).click();
    const picker = page.getByRole("region", { name: "Rewind: pick a start" });
    await expect(picker).toBeVisible();
    await picker.getByRole("group", { name: "Start bars back" }).getByRole("button").first().click();

    const controls = page.getByRole("region", { name: "Rewind controls" });
    await expect(controls).toBeVisible({ timeout: 30_000 });
    // Replayed candles are not the live feed: the legend drops LIVE and the cell shows the Rewind badge.
    await expect(cell(page)).toHaveAttribute("data-rewind", "true");
    await expect(legendFeedBadge(page)).toHaveCount(0);
    const badge = cell(page).locator(".lr-rewind-badge");
    await expect(badge).toBeVisible();

    const close = await legend(page).textContent();
    const step = controls.getByRole("button", { name: /^Step forward/ });
    await step.click();
    await step.click();
    await expect.poll(() => legend(page).textContent()).not.toBe(close);
    await expect(controls.getByRole("button", { name: /^Step back/ })).toBeEnabled();

    await controls.getByRole("button", { name: "Exit" }).click();
    // Exiting shows the results sheet; close it.
    const results = page.getByRole("dialog").filter({ hasText: /Rewind results|Fills used replayed prices/ });
    if (await results.isVisible().catch(() => false)) await page.keyboard.press("Escape");
    await expect(controls).toBeHidden();
    await expect(badge).toBeHidden();
    await expect(cell(page)).not.toHaveAttribute("data-rewind", "true");
    await expect(legendFeedBadge(page)).toContainText("LIVE");
    await expect(page.locator(".topbar").getByRole("button", { name: "Rewind", exact: true })).toBeVisible();
  });
});
