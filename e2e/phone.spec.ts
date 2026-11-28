import { expect, test } from "@playwright/test";
import { cell, legend, legendFeedBadge, openApp, shot } from "./helpers";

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

  test("the top bar keeps the change % in view, clear of the action buttons", async ({ page }) => {
    const change = page.locator(".topbar-end .quote .badge-up, .topbar-end .quote .badge-down");
    await expect(change).toBeVisible();
    const box = (await change.boundingBox())!;
    const buttons = await page.locator(".topbar-end > :not(.quote)").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left).filter((x) => x > 0));
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(Math.min(...buttons) + 0.5);
    await shot(page, "phone-topbar-btc");
  });

  test("the symbol search dropdown is opaque", async ({ page }) => {
    await page.locator(".topbar").getByRole("button", { name: "BTCUSDT", exact: true }).click();
    const panel = page.getByRole("dialog", { name: "Symbol search" });
    await expect(panel).toBeVisible();
    await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const bg = await panel.evaluate((el) => getComputedStyle(el).backgroundImage);
    // The glass token over a solid canvas colour: the last layer is an opaque colour, not transparent.
    expect(bg).toContain("linear-gradient");
    const solid = await panel.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(solid).not.toMatch(/rgba\(.*, 0\)|rgba\(.*0\.\d+\)/);
    await shot(page, "phone-search-opaque");
  });

  test("Paper Trading's account cards wrap instead of running off the screen", async ({ page }) => {
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: /Trade/ }).click();
    const tab = page.getByRole("tablist", { name: "Bottom panels" }).getByRole("tab", { name: /Paper Trading/ });
    if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
    const account = page.locator(".account");
    await expect(account).toBeVisible();
    const cards = await account.locator(".stat").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
    expect(cards.length).toBeGreaterThanOrEqual(3);
    for (const right of cards) expect(right).toBeLessThanOrEqual(390);
    expect(await account.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await shot(page, "phone-paper-account");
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

  test("the Quick bar can be dragged by touch, stays on the chart and keeps its spot after a reload", async ({ page }) => {
    // Star two tools so the bar shows (the saved preference is read on load).
    await page.evaluate(() => localStorage.setItem("tradeview:drawings-ui", JSON.stringify({ favorites: ["trend", "hline"] })));
    await page.reload();
    await expect(legend(page)).toBeVisible({ timeout: 90_000 });
    const bar = page.getByRole("toolbar", { name: /^Quick bar/ });
    const grip = page.getByRole("button", { name: "Move the Quick bar" });
    await expect(grip).toBeVisible();
    const before = (await bar.boundingBox())!;
    const g = (await grip.boundingBox())!;
    const [x, y] = [g.x + g.width / 2, g.y + g.height / 2];

    // A real touch drag (Playwright's touchscreen can only tap): down on the grip, move, lift. The grip must keep the
    // gesture (touch-action: none) instead of letting the browser scroll, which would cancel the pointer.
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", px?: number, py?: number) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: px == null ? [] : [{ x: px, y: py! }] });
    await touch("touchStart", x, y);
    for (let i = 1; i <= 10; i++) await touch("touchMove", x - i * 6, y + i * 18);
    await touch("touchEnd");

    await expect.poll(async () => (await bar.boundingBox())!.y, { message: "the bar follows the finger" }).toBeGreaterThan(before.y + 120);
    const after = (await bar.boundingBox())!;
    expect(after.x, "it also moved left").toBeLessThan(before.x - 20);
    // Still wholly inside the chart cell.
    const chart = (await cell(page).boundingBox())!;
    expect(after.x).toBeGreaterThanOrEqual(chart.x);
    expect(after.y).toBeGreaterThanOrEqual(chart.y);
    expect(after.x + after.width).toBeLessThanOrEqual(chart.x + chart.width + 0.5);
    expect(after.y + after.height).toBeLessThanOrEqual(chart.y + chart.height + 0.5);

    // The spot is saved as shares of the free space, and a reload puts the bar back there.
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("tradeview:drawings-ui") ?? "{}").quickBar as { x: number; y: number } | null);
    expect(saved, "the dragged spot is saved").not.toBeNull();
    expect(saved!.y).toBeGreaterThan(0.1);
    await page.reload();
    await expect(legend(page)).toBeVisible({ timeout: 90_000 });
    await expect(bar).toBeVisible();
    await expect.poll(async () => Math.round((await bar.boundingBox())!.y)).toBe(Math.round(after.y));
    expect(Math.round((await bar.boundingBox())!.x)).toBe(Math.round(after.x));

    // And a tap on a tool still arms it (the drag handling must not eat taps).
    const trend = bar.getByRole("button", { name: "Trend line" });
    await trend.tap();
    await expect(trend).toHaveAttribute("aria-pressed", "true");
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
