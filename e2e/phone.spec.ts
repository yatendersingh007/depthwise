import { expect, test } from "@playwright/test";
import { legend, legendFeedBadge, openApp, shot } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

test.describe("phone (390 px)", () => {
  test.beforeEach(async ({ page }) => {
    await openApp(page);
  });

  test("the page never scrolls sideways and the bottom nav stays on screen", async ({ page }) => {
    const width = await page.evaluate(() => ({ inner: window.innerWidth, scroll: document.documentElement.scrollWidth }));
    expect(width.inner).toBe(390);
    expect(width.scroll).toBeLessThanOrEqual(390);
    const nav = page.getByRole("navigation", { name: "Sections" });
    await expect(nav).toBeInViewport({ ratio: 1 });
  });

  test("drawing tools open as a bottom sheet", async ({ page }) => {
    const tools = page.getByRole("group", { name: "Drawing tools" });
    await tools.getByRole("button", { name: "All lines tools" }).click();
    const menu = page.getByRole("menu", { name: "Lines" });
    await expect(menu).toBeVisible();
    const sheet = page.locator("[data-esc-layer]").filter({ has: menu });
    // Let the pop-in animation settle before measuring.
    await sheet.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const box = (await sheet.boundingBox())!;
    // Full width, docked to the bottom edge, every row reachable (not under the bottom nav).
    expect(box.x).toBeLessThanOrEqual(1);
    expect(box.width).toBeGreaterThanOrEqual(380);
    expect(Math.round(box.y + box.height)).toBeGreaterThanOrEqual(843);
    const rows = menu.getByRole("menuitemradio");
    const last = rows.last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    const nav = (await page.getByRole("navigation", { name: "Sections" }).boundingBox())!;
    const lastBox = (await last.boundingBox())!;
    const navCovers = await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x, y)?.closest(".mobile-nav"),
      [lastBox.x + lastBox.width / 2, lastBox.y + lastBox.height / 2] as const,
    );
    expect(navCovers, `last row at ${lastBox.y}..${lastBox.y + lastBox.height} sits under the nav at ${nav.y}`).toBe(false);
    await shot(page, "phone-drawings-sheet");

    // Picking a tool closes the sheet and arms it on the rail.
    const pick = rows.filter({ hasText: /^Ray/ }).first();
    await pick.click();
    await expect(menu).toBeHidden();
    await expect(tools.getByRole("button", { name: /^Lines: Ray/ })).toBeVisible();
  });

  test("every sidebar tab is reachable", async ({ page }) => {
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Markets" }).click();
    const strip = page.getByRole("tablist", { name: "Sidebar" });
    await expect(strip).toBeVisible();
    const names = (await strip.getByRole("tab").allTextContents()).map((t) => t.trim());
    expect(names.length).toBeGreaterThanOrEqual(8);

    // Through the overflow menu: each tab can be picked and ends up selected and on screen.
    const more = page.getByRole("button", { name: /^More sidebar tabs/ });
    await expect(more).toBeVisible();
    await more.click();
    const menu = page.getByRole("menu", { name: "More sidebar tabs" });
    const entries = menu.getByRole("menuitemradio");
    await expect(entries).toHaveCount(names.length);
    await shot(page, "phone-sidebar-more");
    const lastTitle = (await entries.last().locator(".pill-tab-title").textContent())!.trim();
    await entries.last().click();
    await expect(menu).toBeHidden();
    const lastTab = strip.getByRole("tab", { name: new RegExp(`^${lastTitle}`) });
    await expect(lastTab).toHaveAttribute("aria-selected", "true");
    await expect(lastTab).toBeInViewport({ ratio: 1 });

    // And by swiping the strip itself.
    for (const title of [names[0], names[3]]) {
      const tab = strip.getByRole("tab", { name: new RegExp(`^${title.replace(/\d+$/, "")}`) }).first();
      await tab.scrollIntoViewIfNeeded();
      await tab.tap();
      await expect(tab).toHaveAttribute("aria-selected", "true");
    }
  });

  test("the chart keeps its legend and live dot", async ({ page }) => {
    await expect(legend(page)).toContainText("BTCUSDT");
    // On phones the LIVE badge shrinks to a dot; its text stays for screen readers.
    const badge = legendFeedBadge(page);
    await expect(badge).toContainText("LIVE");
    await expect(badge).toHaveAttribute("data-tone", "live");
    await shot(page, "phone-chart");
  });
});
