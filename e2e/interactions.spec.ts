import { expect, test, type Page } from "@playwright/test";
import { cell, chartBox, enableChartTestHooks, legend, openApp } from "./helpers";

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

/** The geometry hook a chart cell publishes in e2e runs (frontend/src/lib/chartTestApi.ts), called inside the page. */
function chartHook(page: Page, i: number) {
  return {
    plotWidth: () => page.evaluate((c) => (window as any).__depthwiseTest.cells[c].plotWidth() as number, i),
    range: () => page.evaluate((c) => (window as any).__depthwiseTest.cells[c].logicalRange() as { from: number; to: number } | null, i),
    timeAt: (x: number) => page.evaluate(([c, xx]) => (window as any).__depthwiseTest.cells[c].barAt(xx)?.time as number | undefined, [i, x] as const),
  };
}

test.describe("Center on clicked bar", () => {
  /**
   * Two linked charts (BTC and ETH, both 1H, link group 1) that no longer share the visible range, chart 2
   * panned away from the right edge, and chart 1 clicked at an x inside one bar. Returns what the checks need.
   */
  async function setUp(page: Page, centerOn: boolean) {
    await enableChartTestHooks(page);
    await openApp(page);
    await page.getByRole("group", { name: "Chart layout" }).getByRole("button", { name: "2 charts side by side" }).click();
    await expect(legend(page, 1)).toBeVisible({ timeout: 60_000 });
    const a = chartHook(page, 0);
    const b = chartHook(page, 1);
    await expect.poll(() => b.range()).not.toBeNull();

    await cell(page, 0).locator(".lr-link-btn").click();
    const menu = page.getByRole("menu", { name: "Link group" });
    const visible = menu.getByRole("menuitemcheckbox", { name: "Visible range" });
    const center = menu.getByRole("menuitemcheckbox", { name: "Center on clicked bar" });
    await expect(center).toHaveAttribute("aria-checked", "false"); // off by default
    await visible.click(); // the panning below must stay on chart 2
    await expect(visible).toHaveAttribute("aria-checked", "false");
    if (centerOn) {
      await center.click();
      await expect(center).toHaveAttribute("aria-checked", "true");
    }
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();

    const boxA = (await cell(page, 0).locator(".chart").boundingBox())!;
    const boxB = (await cell(page, 1).locator(".chart").boundingBox())!;
    await page.mouse.move(boxB.x + 100, boxB.y + 200);
    await page.mouse.down();
    await page.mouse.move(boxB.x + 300, boxB.y + 200, { steps: 8 });
    await page.mouse.up();
    const widthA = await a.plotWidth();
    const widthB = await b.plotWidth();
    const parked = (await b.range())!;

    // An x inside one bar of chart 1 (the same bar 2 px either side), so rounding cannot pick a neighbour.
    let x = Math.round(widthA * 0.45);
    for (; x < widthA - 40; x++) {
      const [l, m, r] = await Promise.all([a.timeAt(x - 2), a.timeAt(x), a.timeAt(x + 2)]);
      if (m != null && l === m && r === m) break;
    }
    const time = (await a.timeAt(x))!;
    // One click only: the chart swallows a second click inside 500 ms as a possible double click.
    await page.mouse.click(boxA.x + x, boxA.y + 200);
    return { b, widthB, parked, time };
  }

  test("a click on one linked chart puts exactly that bar in the middle of the other, keeping its zoom", async ({ page }) => {
    const { b, widthB, parked, time } = await setUp(page, true);
    await expect.poll(() => b.timeAt(widthB / 2), { message: "the bar in the middle of chart 2" }).toBe(time);
    const r = (await b.range())!;
    const mid = (r.from + r.to) / 2;
    expect(Math.abs(mid - Math.round(mid)), `the middle of chart 2's range (${mid}) sits on a bar, not between two`).toBeLessThan(0.01);
    expect(r.to - r.from, "chart 2 keeps its own zoom").toBeCloseTo(parked.to - parked.from, 6);
    expect(r.from, "chart 2 actually moved").not.toBeCloseTo(parked.from, 3);
  });

  test("with the option off the click leaves the other chart where it is", async ({ page }) => {
    const { b, parked } = await setUp(page, false);
    expect(await b.range()).toEqual(parked);
  });
});
