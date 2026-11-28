import { expect, test, type Page } from "@playwright/test";
import { cell, chartBox, legend, openApp } from "./helpers";

/**
 * Interactions found in the round 3 audit (qa-shots/audit-20261128/round3/): the typed dates must
 * actually submit (the date field's pattern attribute once had a doubled backslash and the browser
 * refused every value), the Go to popup's tabs must not sit under a pane separator, the price-scale bell
 * must leave chart shortcuts alone, and the layouts menu must not write the screen into another layout.
 */

const layoutsButton = (page: Page) => page.locator(".topbar").getByRole("button", { name: /^Default|Layouts/ }).first();

async function openLayouts(page: Page) {
  await page.locator(".topbar").getByRole("button", { name: /^Layouts|Default/ }).first().click();
  const menu = page.getByRole("dialog", { name: "Layouts" });
  await expect(menu).toBeVisible();
  return menu;
}

test.describe("typed dates", () => {
  test("Go to: a typed offset and a typed date are accepted by the form (no browser pattern error)", async ({ page }) => {
    await openApp(page);
    await page.getByRole("button", { name: /Go to/i }).first().click().catch(async () => {
      await cell(page).click({ position: { x: 200, y: 200 } });
      await page.keyboard.press("j");
    });
    const dialog = page.getByRole("dialog", { name: "Go to" });
    await expect(dialog).toBeVisible();
    // The auto-filled date box must match its own pattern: this is what blocked every submit.
    const day = dialog.getByLabel("Pick a date (YYYY-MM-DD)");
    await day.fill("2025-06-15");
    const valid = await day.evaluate((el: HTMLInputElement) => el.validity.valid);
    expect(valid, "the date box refuses a real date through its pattern").toBe(true);
    const text = dialog.getByPlaceholder("2024-03-12 14:05 or -3d");
    await text.fill("-3d");
    await text.press("Enter");
    // Submitted: the popup closes and no native validation bubble kept it open.
    await expect(dialog).toBeHidden();
  });

  test("Rewind: a typed start date starts the replay", async ({ page }) => {
    await openApp(page);
    await page.locator(".topbar").getByRole("button", { name: "Rewind", exact: true }).click();
    const picker = page.getByRole("region", { name: "Rewind: pick a start" });
    const day = picker.getByLabel("Start date (YYYY-MM-DD, UTC)");
    await day.fill("2025-06-15");
    await picker.getByLabel(/^Start time \(24-hour HH:MM, UTC/).fill("14:05");
    expect(await day.evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(true);
    await picker.getByRole("button", { name: "Start" }).click();
    await expect(page.getByRole("region", { name: "Rewind controls" })).toBeVisible({ timeout: 30_000 });
  });
});

test.describe("go to popup", () => {
  test("its Range tab is clickable at its centre even with an indicator pane under it", async ({ page }) => {
    await openApp(page);
    await cell(page).click({ position: { x: 200, y: 200 } });
    await page.keyboard.press("j");
    const dialog = page.getByRole("dialog", { name: "Go to" });
    await expect(dialog).toBeVisible();
    // The popup fades in (pop-in animation): measure its tab only once it has finished, so the hit test below sees the settled layout.
    await expect.poll(() => dialog.evaluate((el) => el.getAnimations().length === 0 && getComputedStyle(el).opacity === "1")).toBe(true);
    const tab = dialog.getByRole("button", { name: "Range", exact: true });
    const box = (await tab.boundingBox())!;
    const topIsTab = await page.evaluate(
      ([x, y]) => {
        const el = document.elementFromPoint(x, y);
        return !!el && !!el.closest(".lr-date-pop");
      },
      [box.x + box.width / 2, box.y + box.height / 2],
    );
    expect(topIsTab, "something (a pane separator) covers the popup's tab").toBe(true);
    await tab.click();
    await expect(dialog).toBeVisible();
    await expect(tab).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("price-scale bell", () => {
  test("after using the bell, chart keys such as Alt+K still work", async ({ page }) => {
    await openApp(page);
    const box = await chartBox(page);
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    const bell = cell(page).getByRole("button", { name: /^Set an alert at/ });
    await bell.focus();
    await page.keyboard.press("Alt+K");
    await expect(page.getByRole("dialog", { name: "New price alert" })).toBeVisible();
    await expect(legend(page)).toBeVisible();
  });
});

test.describe("layouts menu", () => {
  test("with auto-save off, saving a new layout leaves the previous layout as it was", async ({ page }) => {
    await openApp(page);
    let menu = await openLayouts(page);
    await menu.getByRole("checkbox", { name: /Save changes to .* as I go/ }).uncheck();
    await page.keyboard.press("Escape");
    // Change the screen to 4H (not saved into the active layout).
    await page.getByRole("group", { name: "Timeframe" }).getByRole("button", { name: "4H", exact: true }).click();
    await expect(legend(page).locator(".legend-sym")).toHaveText(/4H/);

    menu = await openLayouts(page);
    await menu.getByRole("button", { name: "Save current charts as new layout" }).click();
    await menu.getByLabel("New layout name").fill("Exp");
    await menu.getByRole("button", { name: "Save", exact: true }).click();
    // The saved layout is listed once it exists.
    await expect(menu.locator("ul li").filter({ hasText: /Exp/ })).toBeVisible();
    // The first layout still holds the 1H chart it had; only the new one holds 4H.
    menu = await openLayouts(page);
    const rows = (await menu.locator("ul li").allTextContents()).join(" | ");
    expect(rows).toMatch(/Default[^|]*1H/i);
    expect(rows).not.toMatch(/Default[^|]*4H/i);
    expect(rows).toMatch(/Exp[^|]*4H/i);
  });

  test("a layout's name stays unique when renamed", async ({ page }) => {
    await openApp(page);
    let menu = await openLayouts(page);
    await menu.getByRole("button", { name: "Save current charts as new layout" }).click();
    await menu.getByLabel("New layout name").fill("Second");
    await menu.getByRole("button", { name: "Save", exact: true }).click();
    menu = await openLayouts(page);
    await menu.getByRole("button", { name: "Rename Second" }).click();
    await menu.getByLabel("Rename Second").fill("Default");
    await menu.getByRole("button", { name: "Save", exact: true }).click();
    const names = (await menu.locator("ul li").allTextContents()).join(" | ");
    expect(names).toMatch(/Default 2/);
  });
});
