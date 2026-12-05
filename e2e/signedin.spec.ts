import { expect, test, type Browser, type Page } from "@playwright/test";
import { cell, openApp, openDockTab, uniqueEmail, waitForCloudState } from "./helpers";

/**
 * Signed-in and phone flows found in the round 2 audit (qa-shots/audit-20261128/round2/REPORT.md):
 * Settings tabs that were out of reach, the Paper ticket label, the cloud-sync notice that never left,
 * and the Order flow menu on a short phone.
 */

const PASSWORD = "e2e correct horse 1";

async function signUp(page: Page, tag: string) {
  const email = uniqueEmail(tag);
  await openApp(page);
  await page.locator(".topbar").getByRole("button", { name: "Sign in" }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Continue as guest" }) });
  await dialog.getByRole("button", { name: "Create a free account" }).click();
  await dialog.getByLabel("Display name").fill("E2E Signed In");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await dialog.getByLabel(/I agree to the/).check();
  await dialog.getByRole("button", { name: "Create account" }).click();
  await expect(page.locator(".topbar").getByRole("button", { name: /^Account: E2E Signed In/ })).toBeVisible({ timeout: 30_000 });
  return email;
}

async function signIn(browser: Browser, email: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await openApp(page);
  await page.locator(".topbar").getByRole("button", { name: "Sign in", exact: true }).click();
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Continue as guest" }) });
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator(".topbar").getByRole("button", { name: /^Account:/ })).toBeVisible({ timeout: 30_000 });
  return { context, page };
}

test.describe("signed in", () => {
  test("every Settings tab is reachable: the strip has a more-tabs menu that opens Security", async ({ page }) => {
    await signUp(page, "settings");
    await page.locator(".topbar").getByRole("button", { name: /^Account:/ }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    const sheet = page.getByRole("dialog", { name: "Settings" });
    await expect(sheet).toBeVisible();
    // The sheet is narrow: Security is scrolled out of view, so the strip offers a menu with every tab.
    const more = sheet.getByRole("button", { name: "More settings sections tabs" });
    await expect(more).toBeVisible();
    await more.click();
    await page.getByRole("menuitemradio", { name: "Security" }).click();
    await expect(sheet.getByRole("tab", { name: "Security" })).toHaveAttribute("aria-selected", "true");
    await expect(sheet.getByRole("button", { name: "Change password" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Change password" })).toBeInViewport();
  });

  test("the cloud-sync notice on a second device goes away by itself", async ({ page, browser }) => {
    const email = await signUp(page, "syncnotice");
    // Something to sync: a 2-chart layout, which must reach the server (1.5 s push debounce) before a second device signs in.
    await page.getByRole("group", { name: "Chart layout" }).getByRole("button", { name: "2 charts side by side" }).click();
    await expect(cell(page, 1)).toBeVisible();
    await waitForCloudState(page, "tradeview:layouts", (v) => {
      const layouts = v as { activeId?: string; items?: { id: string; grid: string }[] } | null;
      return layouts?.items?.find((l) => l.id === layouts.activeId)?.grid === "2";
    });

    const { context, page: second } = await signIn(browser, email);
    const notice = second.getByRole("status").filter({ hasText: "Your synced workspace is ready" });
    await expect(notice).toBeVisible({ timeout: 20_000 });
    // It leaves on its own (8 s), without anyone pressing Dismiss.
    await expect(notice).toBeHidden({ timeout: 20_000 });
    await context.close();
  });

  test("the Paper ticket's limit button writes the price like the rest of the app", async ({ page }) => {
    await openApp(page);
    await openDockTab(page, "Paper Trading");
    const paper = page.getByRole("region", { name: "Paper trading" });
    await paper.getByRole("button", { name: "Limit", exact: true }).click();
    await paper.getByLabel("Order price").fill("59250.59");
    await paper.getByLabel("Quantity").fill("0.005");
    await expect(paper.getByRole("button", { name: "Buy 0.005 BTC at limit 59,250.59" })).toBeVisible();
    await paper.getByRole("button", { name: "Stop", exact: true }).click();
    await paper.getByLabel("Order price").fill("61000");
    await expect(paper.getByRole("button", { name: /^Buy 0\.005 BTC at stop 61,000/ })).toBeVisible();
    await paper.getByRole("button", { name: "Market", exact: true }).click();
    await expect(paper.getByRole("button", { name: "Buy 0.005 BTC at market" })).toBeVisible();
  });
});

test.describe("short phone", () => {
  test.use({ viewport: { width: 390, height: 640 }, isMobile: true, hasTouch: true });

  test("the Order flow menu scrolls above the bottom bar, so Open DOM ladder can be tapped", async ({ page }) => {
    await openApp(page);
    await page.locator(".topbar").getByRole("button", { name: "More actions" }).click();
    await page.getByRole("button", { name: /^Order flow/ }).first().click();
    const menu = page.getByRole("group", { name: /^Order flow for / });
    await expect(menu).toBeVisible();
    // The menu never reaches under the fixed bottom bar.
    const menuBottom = (await menu.boundingBox())!.y + (await menu.boundingBox())!.height;
    const navTop = (await page.getByRole("navigation", { name: "Sections" }).boundingBox())!.y;
    expect(menuBottom, "menu runs under the bottom bar").toBeLessThanOrEqual(navTop + 1);
    // A normal tap (Playwright scrolls the menu to it and refuses a covered target) opens the DOM tab.
    await menu.getByRole("button", { name: /Open DOM ladder/i }).click();
    await expect(page.getByRole("tablist", { name: "Sidebar" }).getByRole("tab", { name: /^DOM/ })).toHaveAttribute("aria-selected", "true");
  });
});
