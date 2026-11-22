import { expect, test } from "@playwright/test";
import { openApp, shot } from "./helpers";

test.describe("sidebar tabs", () => {
  test("tabs that do not fit are reachable from the overflow menu", async ({ page }) => {
    await openApp(page);
    const strip = page.getByRole("tablist", { name: "Sidebar" });
    const tabs = strip.getByRole("tab");
    const count = await tabs.count();
    expect(count).toBeGreaterThanOrEqual(8);

    const more = page.getByRole("button", { name: /^More sidebar tabs/ });
    await expect(more).toBeVisible();
    await expect(more).toHaveAccessibleName(/\d+ out of view/);

    // Keyboard: open, End to the last tab, Enter.
    await more.focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "More sidebar tabs" });
    await expect(menu).toBeVisible();
    const entries = menu.getByRole("menuitemradio");
    await expect(entries).toHaveCount(count);
    await expect(entries.first()).toBeFocused(); // the selected tab (Watchlist)
    await expect(entries.first()).toHaveAttribute("aria-checked", "true");
    await shot(page, "sidebar-more-menu");
    await page.keyboard.press("End");
    const lastTitle = (await entries.last().locator(".pill-tab-title").textContent())!.trim();
    await expect(entries.last()).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu).toBeHidden();
    const last = strip.getByRole("tab", { name: new RegExp(`^${lastTitle}`) });
    await expect(last).toHaveAttribute("aria-selected", "true");
    await expect(last).toBeFocused();
    await expect(last).toBeInViewport({ ratio: 1 });

    // Escape closes the menu and gives focus back to its button.
    await more.click();
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(more).toBeFocused();

    // A click outside closes it too; picking with the mouse works the same.
    await more.click();
    await menu.getByRole("menuitemradio", { name: /^Order book/ }).click();
    await expect(strip.getByRole("tab", { name: /^Order book/ })).toHaveAttribute("aria-selected", "true");
    await more.click();
    await page.mouse.click(10, 880);
    await expect(menu).toBeHidden();
  });

  test("the menu button goes away when every tab fits", async ({ page }) => {
    await page.setViewportSize({ width: 2400, height: 1000 });
    await openApp(page);
    // The sidebar stays 320 px wide, so 9 tabs still overflow: narrow the tab titles' room check by
    // widening the strip instead.
    await page.addStyleTag({ content: ".app { grid-template-columns: 60px minmax(0, 1fr) 1400px !important; }" });
    await expect(page.getByRole("button", { name: /^More sidebar tabs/ })).toHaveCount(0);
  });
});
