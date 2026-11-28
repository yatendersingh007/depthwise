import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { SHOTS_DIR, cell, chartBox, enableChartTestHooks, legend, legendFeedBadge, openApp, shot, waitForLayoutSettled } from "./helpers";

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
    // Settle the bar's reserve measurement (the chart panes re-dock around the transport), then check nothing overlaps.
    await waitForLayoutSettled(page, ['[data-cell="0"] .lr-rewind-badge', '[data-cell="0"] .chart-wrap > .legend', '[data-cell="0"] .chart table > tr, [data-cell="0"] .chart table > tbody > tr', '[aria-label="Rewind controls"]']);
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
    // A linked cell's badge first renders without its date and widens leftwards when it arrives, and
    // indicator legends stream in late: the app re-docks the badge for each. So "clear" has to hold, not
    // be caught once: sample between frames (separate tasks, as a locator read is) until every badge's
    // geometry has not changed for a full second, failing on the first sample where one covers a legend.
    const covered = await page.evaluate(
      () =>
        new Promise<string | null>((resolve) => {
          const sample = () => {
            let sig = "";
            for (const [ci, c] of [...document.querySelectorAll<HTMLElement>("[data-cell]")].entries()) {
              const badge = c.querySelector<HTMLElement>(".lr-rewind-badge");
              if (!badge) continue;
              const b = badge.getBoundingClientRect();
              sig += `${ci}:${[b.left, b.top, b.width, b.height].map(Math.round)};`;
              for (const l of c.querySelectorAll<HTMLElement>(".chart-wrap > .legend, .chart-wrap > .ix-legend")) {
                const r = l.getBoundingClientRect();
                if (Math.min(b.right, r.right) - Math.max(b.left, r.left) > 0.5 && Math.min(b.bottom, r.bottom) - Math.max(b.top, r.top) > 0.5)
                  return { sig, hit: `cell ${ci + 1}: badge [${[b.left, b.top, b.right, b.bottom].map(Math.round)}] covers .${l.className.split(" ")[0]} [${[r.left, r.top, r.right, r.bottom].map(Math.round)}]` };
              }
            }
            return { sig, hit: null };
          };
          const t0 = performance.now();
          let last = "";
          let since = t0;
          const tick = () => {
            const { sig, hit } = sample();
            const now = performance.now();
            if (hit) return resolve(hit);
            if (sig !== last) {
              last = sig;
              since = now;
            }
            if (now - since >= 1000) return resolve(null);
            if (now - t0 > 10_000) return resolve("badge geometry never settled");
            setTimeout(tick, 4);
          };
          tick();
        }),
    );
    expect(covered, "Rewind badge settles clear of every legend").toBeNull();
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
    await enableChartTestHooks(page);
    await openApp(page);
    // Canvas controls: hard snap plus indicator lines.
    await page.getByRole("group", { name: "Drawing tools" }).getByRole("button", { name: /^Canvas controls/ }).click();
    const snap = page.getByRole("region", { name: "Snap" }).or(page.locator("section[aria-label=Snap]"));
    await snap.getByRole("button", { name: "Snap hard" }).click();
    const plus = snap.getByRole("button", { name: "+ Indicators" });
    if ((await plus.getAttribute("aria-pressed")) !== "true") await plus.click();
    await expect(plus).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");

    // Where SMA 20 sits, from the chart's own price scale (lib/chartTestApi.ts): no canvas pixels,
    // so antialiasing, DPR and theme cannot move the answer. Walk across the pane for a bar where
    // the average is 12 px clear of every snap target: hard snap takes the nearest one, so a candle
    // or another line right next to the average would (correctly) win.
    const box = await chartBox(page);
    const legendValue = async () => {
      const text = await cell(page)
        .getByRole("listitem")
        .filter({ has: page.getByRole("button", { name: "SMA 20", exact: true }) })
        .innerText();
      const m = text.match(/[\d,]+\.\d+/);
      return m ? Number(m[0].replace(/,/g, "")) : null;
    };
    let hit: { xCss: number; yCss: number; sma: number } | null = null;
    for (let f = 0.3; f <= 0.85 && !hit; f += 0.02) {
      const xCss = Math.round(box.width * f);
      await page.mouse.move(box.x + xCss, box.y + Math.round(box.height * 0.5));
      await expect.poll(legendValue).not.toBeNull();
      const sma = await legendValue();
      if (sma == null) continue;
      const yCss = await page.evaluate(
        ({ x, sma, height }) => {
          type Probe = {
            priceToY(p: number): number | null;
            barAt(x: number): { open: number; high: number; low: number; close: number } | null;
            levelsAt(x: number): number[];
          };
          const api = (window as unknown as { __depthwiseTest?: { cells?: Record<number, Probe> } }).__depthwiseTest?.cells?.[0];
          if (!api) return null;
          const y = api.priceToY(sma);
          const bar = api.barAt(x);
          if (y == null || !bar) return null;
          if (y < 40 || y > height - 40) return null;
          const rows = [bar.open, bar.high, bar.low, bar.close, ...api.levelsAt(x)]
            .map((p) => api.priceToY(p))
            .filter((r): r is number => r != null && Math.abs(r - y) > 0.5);
          return rows.every((r) => Math.abs(r - y) >= 12) ? y : null;
        },
        { x: xCss, sma, height: box.height },
      );
      if (yCss != null) hit = { xCss, yCss, sma };
    }
    expect(hit, "a bar whose SMA 20 line is clear of every snap target").not.toBeNull();
    const { xCss, yCss, sma } = hit!;

    // A horizontal line placed 4 px off the line lands exactly on the average.
    await page.keyboard.press("h");
    await page.mouse.click(box.x + xCss, box.y + yCss + 4);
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
