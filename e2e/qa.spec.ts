import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { SHOTS_DIR, cell, chartBox, legend, legendFeedBadge, openApp, shot } from "./helpers";

/**
 * The checks that were manual until V6: each one asserts what it can and saves a screenshot to
 * ../qa-shots/v6 for a human look.
 */

type Box = { x: number; y: number; width: number; height: number };
const overlapY = (a: Box, b: Box) => Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
const overlapX = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
const intersects = (a: Box, b: Box) => overlapX(a, b) > 0.5 && overlapY(a, b) > 0.5;

/** The rows of the chart's pane table: price pane, separators, more panes, then the time axis. */
const paneRows = (page: Page) => cell(page).locator(".chart table > tr, .chart table > tbody > tr");

/** The box of the last indicator pane (the RSI pane in the default set): the row before the time axis. */
async function lastPaneBox(page: Page): Promise<Box> {
  const rows = paneRows(page);
  const n = await rows.count();
  const box = await rows.nth(n - 2).boundingBox();
  if (!box) throw new Error("no indicator pane");
  return box;
}

/**
 * The tallest run of saturated (label coloured) pixels in the main pane's price axis, 3 px in from
 * its right edge, in CSS px. The last-price tag is the only label there when no indicator is shown.
 */
async function priceTagHeight(page: Page): Promise<number> {
  return page.evaluate(() => {
    const td = document.querySelector<HTMLElement>('[data-cell="0"] .chart table tr td:nth-child(3)');
    const canvases = [...(td?.querySelectorAll("canvas") ?? [])];
    if (!canvases.length) return 0;
    const { width, height } = canvases[0];
    const ratio = width / canvases[0].getBoundingClientRect().width;
    const layers = canvases.map((c) => c.getContext("2d")!.getImageData(0, 0, width, height).data);
    const x = width - Math.round(3 * ratio);
    let best = 0;
    let run = 0;
    for (let y = 0; y < height; y++) {
      // The topmost layer that painted this pixel.
      let px: number[] | null = null;
      for (let l = layers.length - 1; l >= 0 && !px; l--) {
        const i = (y * width + x) * 4;
        if (layers[l][i + 3] > 200) px = [layers[l][i], layers[l][i + 1], layers[l][i + 2]];
      }
      const saturated = !!px && Math.max(...px) - Math.min(...px) > 50;
      run = saturated ? run + 1 : 0;
      best = Math.max(best, run);
    }
    return best / ratio;
  });
}

/** A chart with no indicators, so the price axis holds only the last-price tag. */
async function openBareChart(page: Page) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("e2e-seeded")) return;
    sessionStorage.setItem("e2e-seeded", "1");
    localStorage.setItem(
      "tradeview:v1",
      JSON.stringify({ charts: [{ symbol: "BTCUSDT", interval: "1h", indicators: [], chartType: "candles", scale: "normal" }], layout: "1", active: 0 }),
    );
  });
  await openApp(page);
}

async function setCountdown(page: Page, on: boolean) {
  await page.locator(".topbar").getByRole("button", { name: "Default" }).click();
  const menu = page.getByRole("dialog", { name: "Layouts" });
  const box = menu.getByRole("checkbox", { name: "Bar close countdown on the price scale" });
  await box.setChecked(on);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
}

const axisCell = (page: Page): Locator => cell(page).locator(".chart table tr").first().locator("td").nth(2);

test.describe("V5 manual checks", () => {
  test("the bar-close countdown shows on 1H", async ({ page }) => {
    await openBareChart(page);
    await expect(page.getByRole("group", { name: "Timeframe" }).getByRole("button", { name: "1H" })).toHaveAttribute("aria-pressed", "true");
    await expect(legendFeedBadge(page)).toContainText("LIVE");
    // Price row plus timer row (20 + 15 px) with the countdown; the library's plain label without it.
    await expect.poll(() => priceTagHeight(page)).toBeGreaterThanOrEqual(30);
    const withCountdown = await priceTagHeight(page);
    await shot(page, "qa-countdown-1h", { locator: axisCell(page) });

    await setCountdown(page, false);
    await expect.poll(() => priceTagHeight(page)).toBeLessThan(withCountdown - 8);
    await setCountdown(page, true);
    await expect.poll(() => priceTagHeight(page)).toBeGreaterThanOrEqual(30);
  });

  test("the Rewind badge shows and the transport keeps clear of the RSI pane", async ({ page }) => {
    await openApp(page);
    await page.locator(".topbar").getByRole("button", { name: "Rewind", exact: true }).click();
    await page.getByRole("region", { name: "Rewind: pick a start" }).getByRole("group", { name: "Start bars back" }).getByRole("button").first().click();
    const controls = page.getByRole("region", { name: "Rewind controls" });
    await expect(controls).toBeVisible({ timeout: 30_000 });
    const badge = cell(page).locator(".lr-rewind-badge");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveText(/\S/);
    // Settle the bar's reserve measurement, then check nothing overlaps.
    await page.waitForTimeout(500);
    const [badgeBox, legendBox, controlsBox, rsi] = await Promise.all([badge.boundingBox(), legend(page).boundingBox(), controls.boundingBox(), lastPaneBox(page)]);
    expect(intersects(badgeBox!, legendBox!), "Rewind badge covers the legend").toBe(false);
    expect(overlapY(controlsBox!, rsi), "Rewind bar covers the RSI pane").toBeLessThanOrEqual(1);
    await shot(page, "qa-rewind-badge");
    await controls.getByRole("button", { name: "Exit" }).click();
    await expect(controls).toBeHidden();
  });

  test("in a 4-chart grid the Rewind badge keeps clear of every legend", async ({ page }) => {
    await openApp(page);
    await page.getByRole("group", { name: "Chart layout" }).getByRole("button", { name: "4 charts", exact: true }).click();
    await expect(cell(page, 3)).toBeVisible();
    await expect(legend(page, 3)).toBeVisible({ timeout: 60_000 });
    await cell(page, 0).click({ position: { x: 120, y: 120 } });
    await page.locator(".topbar").getByRole("button", { name: "Rewind", exact: true }).click();
    await page.getByRole("region", { name: "Rewind: pick a start" }).getByRole("group", { name: "Start bars back" }).getByRole("button").first().click();
    const controls = page.getByRole("region", { name: "Rewind controls" });
    await expect(controls).toBeVisible({ timeout: 30_000 });
    await expect(cell(page, 0).locator(".lr-rewind-badge")).toBeVisible();
    await page.waitForTimeout(500);
    for (let i = 0; i < 4; i++) {
      const badge = cell(page, i).locator(".lr-rewind-badge");
      if (!(await badge.isVisible())) continue; // only linked cells follow along
      const [badgeBox, legendBox] = await Promise.all([badge.boundingBox(), legend(page, i).boundingBox()]);
      expect(intersects(badgeBox!, legendBox!), `Rewind badge covers the legend in cell ${i + 1}`).toBe(false);
      const ix = cell(page, i).locator(".chart-wrap > .ix-legend").first();
      if (await ix.isVisible()) expect(intersects(badgeBox!, (await ix.boundingBox())!), `Rewind badge covers the indicator legend in cell ${i + 1}`).toBe(false);
    }
    await shot(page, "qa-rewind-badge-grid");
    await controls.getByRole("button", { name: "Exit" }).click();
    await expect(controls).toBeHidden();
  });

  test("the date-range bar keeps clear of the RSI pane", async ({ page }) => {
    await openApp(page);
    const range = cell(page).getByRole("toolbar", { name: "Date range" });
    await expect(range).toBeVisible();
    await expect(cell(page).getByRole("toolbar", { name: "RSI 14 pane" })).toBeVisible();
    const [rangeBox, rsi] = await Promise.all([range.boundingBox(), lastPaneBox(page)]);
    expect(overlapY(rangeBox!, rsi), "date-range bar covers the RSI pane").toBeLessThanOrEqual(1);
    await shot(page, "qa-rsi-range-bar", { locator: cell(page) });
  });

  test("the PNG export has the footer band", async ({ page }) => {
    await openApp(page);
    await page.locator(".topbar").getByRole("button", { name: "Chart image or bar export" }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menu", { name: "Screenshot" }).getByRole("menuitem", { name: "Download chart image" }).click(),
    ]);
    expect(download.suggestedFilename()).toMatch(/\.png$/);
    fs.mkdirSync(SHOTS_DIR, { recursive: true });
    const file = path.join(SHOTS_DIR, "qa-export.png");
    await download.saveAs(file);
    const png = fs.readFileSync(file);
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    const w = png.readUInt32BE(16);
    const h = png.readUInt32BE(20);
    const chart = await chartBox(page);
    const dpr = await page.evaluate(() => window.devicePixelRatio);
    // The image is the chart plus a footer band (wordmark, symbol, OHLC, time, credit) under it.
    expect(w).toBeGreaterThanOrEqual(Math.floor(chart.width * dpr) - 2);
    expect(h).toBeGreaterThan(chart.height * dpr + 20);
  });

  test("every chart legend carries a LIVE badge", async ({ page }) => {
    await openApp(page);
    await page.getByRole("group", { name: "Chart layout" }).getByRole("button", { name: "2 charts side by side" }).click();
    await expect(cell(page, 1)).toBeVisible();
    await expect(legend(page, 1)).toBeVisible({ timeout: 60_000 });
    await expect(legendFeedBadge(page, 0)).toContainText("LIVE");
    await expect(legendFeedBadge(page, 1)).toContainText("LIVE");
    await expect(page.locator(".topbar .quote [data-feed-badge]")).toContainText("LIVE");
    await shot(page, "qa-legend-live");
  });

  test("+ Indicators snap puts a level on the moving average", async ({ page }) => {
    await openApp(page);
    // Canvas controls: hard snap plus indicator lines.
    await page.getByRole("group", { name: "Drawing tools" }).getByRole("button", { name: /^Canvas controls/ }).click();
    const snap = page.getByRole("region", { name: "Snap" }).or(page.locator("section[aria-label=Snap]"));
    await snap.getByRole("button", { name: "Snap hard" }).click();
    const plus = snap.getByRole("button", { name: "+ Indicators" });
    if ((await plus.getAttribute("aria-pressed")) !== "true") await plus.click();
    await expect(plus).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");

    // Find the SMA 20 line's pixel row a third of the way across the price pane.
    const swatch = await cell(page)
      .getByRole("listitem")
      .filter({ has: page.getByRole("button", { name: "SMA 20", exact: true }) })
      .locator(".ix-legend-values > span")
      .first()
      .evaluate((el) => getComputedStyle(el).color);
    expect(swatch, "SMA 20 legend colour").toBeTruthy();
    const box = await chartBox(page);
    // Pick a column where no candle pixel sits within 12 px of the SMA: hard snap goes to the
    // nearest target, so a candle open/close right next to the average would (correctly) win.
    const found = await page.evaluate(
      ({ width, color }) => {
        const rgb = (s: string) => {
          s = s.trim();
          if (s.startsWith("#")) return [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
          return s.match(/\d+/g)!.slice(0, 3).map(Number);
        };
        const near = (d: Uint8ClampedArray, i: number, [r, g, b]: number[], tol: number) =>
          d[i + 3] >= 200 && Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < tol;
        const sma = rgb(color);
        const root = getComputedStyle(document.documentElement);
        // Candles are drawn in the canvas tokens (the text-safe --up/--down can differ from them).
        const candles = [rgb(root.getPropertyValue("--chart-up")), rgb(root.getPropertyValue("--chart-down"))];
        const td = document.querySelector<HTMLElement>('[data-cell="0"] .chart table tr td:nth-child(2)');
        const canvases = [...(td?.querySelectorAll("canvas") ?? [])];
        const ratio = canvases[0].width / canvases[0].getBoundingClientRect().width;
        for (let f = 0.2; f <= 0.8; f += 0.01) {
          const xCss = Math.round(width * f);
          const x = Math.round(xCss * ratio);
          let best = -1;
          let bestD = Infinity;
          const candleRows: number[] = [];
          for (const c of canvases) {
            const d = c.getContext("2d")!.getImageData(x, 0, 1, c.height).data;
            for (let y = 0; y < c.height; y++) {
              const i = y * 4;
              if (d[i + 3] < 200) continue;
              const dist = Math.abs(d[i] - sma[0]) + Math.abs(d[i + 1] - sma[1]) + Math.abs(d[i + 2] - sma[2]);
              if (dist < bestD) {
                bestD = dist;
                best = y;
              }
              if (candles.some((col) => near(d, i, col, 60))) candleRows.push(y);
            }
          }
          if (bestD >= 60) continue;
          if (candleRows.some((y) => Math.abs(y - best) / ratio < 12)) continue;
          return { xCss, yCss: best / ratio };
        }
        return null;
      },
      { width: box.width, color: swatch! },
    );
    expect(found, "SMA 20 line found clear of candles on the canvas").not.toBeNull();
    const { xCss, yCss } = found!;

    // The SMA value at that bar, from the legend while the crosshair is there.
    await page.mouse.move(box.x + xCss, box.y + yCss!);
    const sma = Number(
      (
        await cell(page)
          .getByRole("listitem")
          .filter({ has: page.getByRole("button", { name: "SMA 20", exact: true }) })
          .innerText()
      )
        .match(/[\d,]+\.\d+/)![0]
        .replace(/,/g, ""),
    );

    // A horizontal line placed 4 px off the line lands exactly on the average.
    await page.keyboard.press("h");
    await page.mouse.click(box.x + xCss, box.y + yCss! + 4);
    await expect.poll(() => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem("tradeview:drawings") ?? "{}")).flat().length)).toBeGreaterThan(0);
    const price = await page.evaluate(() => {
      const all = Object.values(JSON.parse(localStorage.getItem("tradeview:drawings") ?? "{}")).flat() as { type: string; points: { price: number }[] }[];
      return all.find((d) => d.type === "hline" || /horizontal/i.test(d.type))?.points[0].price ?? all.at(-1)?.points[0].price;
    });
    await shot(page, "qa-snap-indicators", { locator: cell(page) });
    expect(price).toBeDefined();
    expect(Math.abs(price! - sma) / sma, `level ${price} vs SMA ${sma}`).toBeLessThan(0.0005);
  });
});
