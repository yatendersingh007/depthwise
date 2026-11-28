import { expect, test, type Page } from "@playwright/test";
import { cell, chartBox, enableChartTestHooks, legend, openApp, openDockTab, openSidebarTab, waitForLayoutSettled } from "./helpers";

/**
 * Round 3 leftovers (qa-shots/audit-20261128/round3/REPORT.md): layered Escape, the analyst when it is
 * unavailable, the price-scale bell on touch, the equity hover, the Go to time box and two phone details.
 */

async function drawTrend(page: Page) {
  const tools = page.getByRole("group", { name: "Drawing tools" });
  await tools.getByRole("button", { name: "Lines: Trend line" }).click();
  const box = await chartBox(page);
  await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.3);
  await page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.45);
  return tools;
}

test.describe("layered Escape", () => {
  test("with a drawing selected and a tool armed, the first Esc puts the tool away and the next clears the selection", async ({ page }) => {
    await openApp(page);
    const tools = await drawTrend(page);
    const del = page.getByRole("button", { name: /^Delete/ }).filter({ hasText: "Del" });
    await expect(del).toBeVisible(); // the new drawing is selected
    const trend = tools.getByRole("button", { name: "Lines: Trend line" });
    await trend.click(); // arm the tool again
    await expect(trend).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(trend).toHaveAttribute("aria-pressed", "false");
    await expect(del, "the selection must survive the first Esc").toBeVisible();
    await page.keyboard.press("Escape");
    await expect(del).toBeHidden();
  });
});

test.describe("analyst unavailable", () => {
  test("Alt+Y moves focus into the panel, and an earlier chat stays readable under the notice", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "tradeview:ai-chat",
        JSON.stringify({
          messages: [
            { id: "m1", role: "user", content: "What does RSI say here?" },
            { id: "m2", role: "assistant", content: "RSI is near the middle, so momentum is neutral." },
          ],
          threadId: "e2eold01",
        }),
      );
    });
    // The fixture-mode backend has a fake model configured (playwright.config.ts), so the "analyst is off" status is stubbed.
    await page.route("**/api/ai/status", (route) => route.fulfill({ json: { enabled: false, signedIn: false, credits: null, byok: null } }));
    await openApp(page);
    await cell(page).click({ position: { x: 200, y: 200 } });
    await page.keyboard.press("Alt+y");
    await expect(page.getByTestId("ai-unavailable")).toBeVisible();
    await expect(page.getByText("RSI is near the middle, so momentum is neutral.")).toBeVisible();
    const inside = await page.evaluate(() => !!document.activeElement?.closest("[data-ai-panel]"));
    expect(inside, "focus stays on the chart after Alt+Y").toBe(true);
  });
});

test.describe("go to", () => {
  test("a daily chart has no time box, an hourly one does", async ({ page }) => {
    await openApp(page);
    const goTo = async () => {
      await cell(page).click({ position: { x: 200, y: 200 } });
      await page.keyboard.press("j");
      const dialog = page.getByRole("dialog", { name: "Go to" });
      await expect(dialog).toBeVisible();
      return dialog;
    };
    let dialog = await goTo();
    await expect(dialog.getByLabel(/^Pick a time/)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await page.getByRole("group", { name: "Timeframe" }).getByRole("button", { name: "1D", exact: true }).click();
    await expect(legend(page).locator(".legend-sym")).toHaveText(/1D/);
    dialog = await goTo();
    await expect(dialog.getByLabel(/^Pick a time/)).toHaveCount(0);
    await expect(dialog.getByLabel("Pick a date (YYYY-MM-DD)")).toBeVisible();
  });
});

test.describe("strategy lab equity hover", () => {
  test("the tooltip has an equity value at every position along the curve", async ({ page }) => {
    await openApp(page);
    await openDockTab(page, "Strategy Lab");
    const lab = page.getByRole("region", { name: "Strategy Lab" });
    const template = lab.getByRole("button", { name: "MA crossover" });
    if (!(await template.isVisible())) await lab.getByText("Templates & saved strategies").first().click();
    await template.click();
    await lab.getByRole("button", { name: /^Run$/ }).click();
    await expect(lab.getByRole("tab", { name: /^Trade log/ })).toBeVisible({ timeout: 60_000 });
    const chart = lab.locator(".equity-chart").first();
    await expect(chart).toBeVisible();
    // The sweep below maps mouse x to chart positions: let the chart finish sizing itself first.
    await waitForLayoutSettled(page, [".equity-chart"]);
    // The curve sits below the fold of the panel: mouse coordinates are viewport coordinates, so bring it into view first.
    await chart.scrollIntoViewIfNeeded();
    await waitForLayoutSettled(page, [".equity-chart"]);
    const box = (await chart.boundingBox())!;
    expect(box.y + box.height, "the equity chart is inside the viewport").toBeLessThanOrEqual(page.viewportSize()!.height);
    // The plot area is the first row's middle cell (left scale, plot, right price axis); the tooltip only exists over it.
    const plot = (await chart.locator("table tr").first().locator("td").nth(1).boundingBox())!;
    expect(plot.width, "the equity plot has a width to sweep").toBeGreaterThan(200);
    const tip = lab.locator(".lab-eq-tip");
    const bad: string[] = [];
    const N = 80;
    for (let i = 0; i < N; i++) {
      // Every sample across the plot, from its first pixel to its last.
      const x = plot.x + 1 + ((plot.width - 3) * i) / (N - 1);
      await page.mouse.move(x, box.y + box.height * 0.3);
      // The tooltip must be there, and be this position's (it re-renders on each crosshair move, and hugs the pointer).
      await expect(tip, `tooltip at sample ${i}`).toHaveCount(1);
      await expect
        .poll(() => tip.evaluate((el, relX) => Math.abs((el.getBoundingClientRect().left > relX ? el.getBoundingClientRect().left - 14 : el.getBoundingClientRect().right + 14) - relX) < 3, x), { message: `tooltip follows the pointer at sample ${i}` })
        .toBe(true);
      const text = (await tip.textContent()) ?? "";
      if (!/Equity\s*\D{0,3}\d/.test(text)) bad.push(`${i}: ${text.replace(/\s+/g, " ").slice(0, 60)}`);
    }
    expect(bad, `samples with no equity value: ${bad.join(" | ")}`).toEqual([]);
  });
});

test.describe("price-scale bell hover", () => {
  test("a jump from the pane onto the price labels leaves the bell reachable for a moment, then it goes", async ({ page }) => {
    await openApp(page);
    const box = await chartBox(page);
    const y = box.y + box.height * 0.4;
    const bell = cell(page).getByRole("button", { name: /^Set an alert at/ });
    const live = () => bell.evaluate((el) => getComputedStyle(el).pointerEvents === "auto");
    await page.mouse.move(box.x + box.width * 0.5, y);
    await expect.poll(live).toBe(true);
    // One jump, no steps in between: from the pane straight onto the price labels beyond the bell.
    await page.mouse.move(box.x + box.width - 22, y);
    expect(await live(), "the bell must not vanish the moment the pointer is on the labels").toBe(true);
    // Back onto the bell, inside the grace period: it opens the alert sheet.
    const b = (await bell.boundingBox())!;
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await bell.click();
    await expect(page.getByRole("dialog", { name: "New price alert" })).toBeVisible();
  });

  test("the bell does go away once the pointer stays on the price labels", async ({ page }) => {
    await openApp(page);
    const box = await chartBox(page);
    const y = box.y + box.height * 0.4;
    const bell = cell(page).getByRole("button", { name: /^Set an alert at/ });
    await page.mouse.move(box.x + box.width * 0.5, y);
    await expect.poll(() => bell.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("auto");
    await page.mouse.move(box.x + box.width - 22, y);
    await expect.poll(() => bell.evaluate((el) => getComputedStyle(el).pointerEvents), { timeout: 3000 }).toBe("none");
  });
});

test.describe("touch", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("a plain tap on the chart shows the price-scale bell", async ({ page }) => {
    await enableChartTestHooks(page);
    await openApp(page);
    const box = await chartBox(page);
    await page.touchscreen.tap(box.x + box.width * 0.4, box.y + box.height * 0.4);
    const bell = cell(page).getByRole("button", { name: /^Set an alert at/ });
    await expect(bell).toBeAttached();
    await expect.poll(() => bell.evaluate((el) => Number(getComputedStyle(el).opacity)), { timeout: 5000 }).toBeGreaterThan(0.5);
  });

  test("the alert editor's sticky footer is solid, so rows scrolling under it cannot overprint it", async ({ page }) => {
    await openApp(page);
    await page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Markets" }).click();
    await openSidebarTab(page, /^Alerts/);
    await page.locator("#side-panel-alerts").getByRole("button", { name: "New alert" }).first().click();
    const sheet = page.getByRole("dialog").last();
    await expect(sheet).toBeVisible();
    const footerBg = await sheet.evaluate((root) => {
      const sticky = [...root.querySelectorAll<HTMLElement>("*")].find((e) => getComputedStyle(e).position === "sticky" && e.querySelector("button"));
      return sticky ? getComputedStyle(sticky).backgroundImage : "no sticky footer";
    });
    expect(footerBg, "the footer fades out at its top").toBe("none");
  });

  test("the selected colour swatch's ring is not clipped in drawing settings", async ({ page }) => {
    await openApp(page);
    await drawTrend(page);
    await page.getByRole("button", { name: "Settings", exact: true }).first().click();
    const dialog = page.getByRole("dialog").last();
    const swatch = dialog.locator(".swatch-btn.on").first();
    await expect(swatch).toBeVisible();
    const clipped = await swatch.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const ring = 4; // outline 2px + offset 2px
      for (let p = el.parentElement; p; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (/(auto|scroll|hidden|clip)/.test(cs.overflowX + cs.overflowY)) {
          const b = p.getBoundingClientRect();
          return r.left - ring < b.left - 0.5 || r.right + ring > b.right + 0.5;
        }
      }
      return false;
    });
    expect(clipped, "the selection ring runs outside the scrolling sheet").toBe(false);
  });
});
