import { expect, test, type Page } from "@playwright/test";
import { cell, chartBox, enableChartTestHooks, legend, openApp } from "./helpers";

/**
 * Chart grids: linked cells share a symbol, a timeframe, the crosshair and the visible range, a Rewind
 * replays linked cells in lockstep, and the range buttons say what they will do. Fixture market, so the
 * data is the same on every run.
 */

const layoutSwitch = (page: Page) => page.getByRole("group", { name: "Chart layout" });
const timeframe = (page: Page) => page.getByRole("group", { name: "Timeframe" });
const symText = (page: Page, i: number) => legend(page, i).locator(".legend-sym");
const legendText = (page: Page, i: number) => legend(page, i).innerText();

/** Two charts side by side (BTCUSDT and ETHUSDT, 1H), both loaded; cell 0 is focused. */
async function openTwoCharts(page: Page) {
  await enableChartTestHooks(page);
  await openApp(page);
  await layoutSwitch(page).getByRole("button", { name: "2 charts side by side" }).click();
  await expect(cell(page, 1)).toBeVisible();
  await expect(legend(page, 1)).toBeVisible({ timeout: 60_000 });
  await expect(symText(page, 0)).toHaveText("BTCUSDT · 1H");
  await expect(symText(page, 1)).toHaveText("ETHUSDT · 1H");
}

/** Opens a cell's link menu (the chain chip in its corner). */
async function openLinkMenu(page: Page, i: number) {
  await cell(page, i).getByRole("button", { name: /link group/ }).click();
  const menu = page.getByRole("menu", { name: "Link group" });
  await expect(menu).toBeVisible();
  return menu;
}

/** Sets what the linked charts share, through the link menu; the others keep their state. */
async function setShares(page: Page, shares: Partial<Record<"Symbol" | "Interval" | "Crosshair" | "Visible range", boolean>>) {
  const menu = await openLinkMenu(page, 0);
  for (const [name, on] of Object.entries(shares)) {
    const item = menu.getByRole("menuitemcheckbox", { name, exact: true });
    if ((await item.getAttribute("aria-checked")) !== String(on)) await item.click();
    await expect(item).toHaveAttribute("aria-checked", String(on));
  }
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
}

/** Puts the focused chart on another symbol through the symbol search. */
async function pickSymbol(page: Page, symbol: string) {
  await page.locator(".topbar").getByRole("button", { name: /^[A-Z0-9]+USDT$/ }).first().click();
  const search = page.getByRole("dialog", { name: "Symbol search" });
  await search.getByRole("combobox", { name: "Search symbols" }).fill(symbol);
  // An option reads "SOL /USDT Add SOLUSDT to watchlist": base asset, then the quote.
  await search.getByRole("option", { name: new RegExp(`^${symbol.replace(/USDT$/, "")} /USDT`) }).first().click();
  await expect(search).toBeHidden();
}

/** The visible time range of a cell, from the chart's e2e hook (lib/chartTestApi.ts). */
const visibleRange = (page: Page, i: number) =>
  page.evaluate((n) => {
    const api = (window as unknown as { __depthwiseTest?: { cells?: Record<number, { visibleRange(): { from: number; to: number } | null }> } }).__depthwiseTest?.cells?.[n];
    return api?.visibleRange() ?? null;
  }, i);

/** Drags the chart in cell `i` sideways (a pan), the way a person does with the mouse. */
async function panChart(page: Page, i: number, dx: number) {
  const box = await chartBox(page, i);
  const y = box.y + box.height * 0.4;
  const x = box.x + box.width * 0.5;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y, { steps: 5 });
  await page.mouse.move(x + dx, y, { steps: 5 });
  await page.mouse.up();
}

test.describe("linked charts", () => {
  test("symbol and timeframe follow across a link group only while they are shared", async ({ page }) => {
    await openTwoCharts(page);
    // A new grid shares the crosshair and the range; the symbol and timeframe stay per chart.
    await cell(page, 0).locator(".chart").click({ position: { x: 150, y: 150 } });
    await pickSymbol(page, "SOLUSDT");
    await expect(symText(page, 0)).toHaveText("SOLUSDT · 1H");
    await timeframe(page).getByRole("button", { name: "4H", exact: true }).click();
    await expect(symText(page, 0)).toHaveText("SOLUSDT · 4H");
    await expect(symText(page, 1)).toHaveText("ETHUSDT · 1H");

    // Share the symbol and the timeframe: the other chart follows the next change of either.
    await setShares(page, { Symbol: true, Interval: true });
    await timeframe(page).getByRole("button", { name: "1D", exact: true }).click();
    await expect(symText(page, 0)).toHaveText("SOLUSDT · 1D");
    await expect(symText(page, 1)).toHaveText("ETHUSDT · 1D");
    await pickSymbol(page, "XRPUSDT");
    await expect(symText(page, 0)).toHaveText("XRPUSDT · 1D");
    await expect(symText(page, 1)).toHaveText("XRPUSDT · 1D");

    // Switch both off again: a change on one chart stays on that chart.
    await setShares(page, { Symbol: false, Interval: false });
    await timeframe(page).getByRole("button", { name: "1H", exact: true }).click();
    await expect(symText(page, 0)).toHaveText("XRPUSDT · 1H");
    await expect(symText(page, 1)).toHaveText("XRPUSDT · 1D");
  });

  test("the crosshair is mirrored on the linked chart, and stops when Crosshair is switched off", async ({ page }) => {
    await openTwoCharts(page);
    // Same market on both, so the mirrored bar reads the same in both legends.
    await pickSymbol(page, "ETHUSDT");
    await expect(symText(page, 0)).toHaveText("ETHUSDT · 1H");
    await setShares(page, { Crosshair: true });

    const box = await chartBox(page, 0);
    const last = await legendText(page, 1);
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
    // Chart 1 now shows the hovered bar (not its newest one) and chart 2 shows the very same bar.
    await expect.poll(async () => (await legendText(page, 0)) === (await legendText(page, 1))).toBe(true);
    expect(await legendText(page, 1)).not.toBe(last);

    // Crosshair off: hovering another bar of chart 1 leaves chart 2 on its newest bar.
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * 0.9); // away from chart 1's chart, clears the mirror
    await setShares(page, { Crosshair: false });
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.4);
    await expect.poll(async () => (await legendText(page, 0)) !== last).toBe(true);
    await expect(legend(page, 1)).not.toHaveText(await legendText(page, 0));
  });

  test("panning one chart pans the linked chart, and stops when Visible range is switched off", async ({ page }) => {
    await openTwoCharts(page);
    await pickSymbol(page, "ETHUSDT"); // same market and timeframe: the linked range is copied bar for bar
    await expect(symText(page, 0)).toHaveText("ETHUSDT · 1H");
    const bar = 3600;

    const before = await visibleRange(page, 0);
    // Dragging right goes back in time (the chart already sits at its newest bar, so it cannot go the other way yet).
    await panChart(page, 0, 250);
    await expect.poll(async () => (await visibleRange(page, 0))?.to ?? 0).not.toBe(before!.to);
    // The linked chart took the same span (to within one bar).
    await expect
      .poll(async () => {
        const [a, b] = [await visibleRange(page, 0), await visibleRange(page, 1)];
        return a && b ? Math.max(Math.abs(a.from - b.from), Math.abs(a.to - b.to)) : Infinity;
      })
      .toBeLessThanOrEqual(bar);

    // Range off: panning chart 1 again leaves chart 2 where it is.
    await setShares(page, { "Visible range": false });
    const still = await visibleRange(page, 1);
    const moved = await visibleRange(page, 0);
    await panChart(page, 0, -150);
    await expect.poll(async () => (await visibleRange(page, 0))?.to ?? 0).not.toBe(moved!.to);
    expect(await visibleRange(page, 1)).toEqual(still);
  });
});

test.describe("Rewind in a grid", () => {
  test("a linked chart replays along: each step moves both clocks together", async ({ page }) => {
    await openTwoCharts(page);
    await cell(page, 0).locator(".chart").click({ position: { x: 150, y: 150 } });
    await page.locator(".topbar").getByRole("button", { name: "Rewind", exact: true }).click();
    await page.getByRole("region", { name: "Rewind: pick a start" }).getByRole("group", { name: "Start bars back" }).getByRole("button").first().click();
    const controls = page.getByRole("region", { name: "Rewind controls" });
    await expect(controls).toBeVisible({ timeout: 30_000 });
    // Cell 2 is linked with a shared range, so it follows and says so; the controls count it.
    await expect(controls.getByText("+1 linked")).toBeVisible();
    const own = cell(page, 0).locator(".lr-rewind-badge");
    const follower = cell(page, 1).locator(".lr-rewind-badge");
    await expect(own).toHaveText(/^Rewind · \S/);
    await expect(follower).toHaveText(/^Rewind · linked · \d/, { timeout: 30_000 });
    // The clock part of each badge: the replay time after "Rewind · " and after "Rewind · linked · ".
    const clockOf = async (badge: typeof own, prefix: string) => ((await badge.innerText()).replace(prefix, "") || "").trim();
    const step = controls.getByRole("button", { name: /^Step forward/ });

    // Same timeframe on both, so lockstep means the very same replay time on both charts, at the start and after each step.
    let seen = await clockOf(own, "Rewind · ");
    await expect.poll(() => clockOf(follower, "Rewind · linked · ")).toBe(seen);
    for (let i = 0; i < 3; i++) {
      await step.click();
      await expect.poll(() => clockOf(own, "Rewind · ")).not.toBe(seen);
      seen = await clockOf(own, "Rewind · ");
      await expect.poll(() => clockOf(follower, "Rewind · linked · ")).toBe(seen);
    }
    await controls.getByRole("button", { name: "Exit" }).click();
    await expect(controls).toBeHidden();
    await expect(follower).toBeHidden();
  });
});

test.describe("range buttons", () => {
  test("each button's tooltip says what it will do, and the click does it", async ({ page }) => {
    await openApp(page);
    const range = cell(page).getByRole("toolbar", { name: "Date range" });
    const button = (label: string) => range.getByRole("button", { name: label, exact: true });
    const iv = (page: Page) => symText(page, 0);
    await expect(iv(page)).toHaveText("BTCUSDT · 1H");
    // On 1H bars these ranges hold 20 to 3000 bars, so the timeframe stays; the long ones switch.
    for (const [label, tip] of [
      ["1 day", "1 day · stays on 1H bars"],
      ["5 days", "5 days · stays on 1H bars"],
      ["1 month", "1 month · stays on 1H bars"],
      ["3 months", "3 months · stays on 1H bars"],
      ["6 months", "6 months · switches to 4H bars"],
      ["5 years", "5 years · switches to 1W bars"],
      ["All history", "All history · switches to 1W bars"],
    ] as const) {
      await expect(button(label)).toHaveAttribute("title", tip);
    }

    // The words are true: 6 months moves the chart to 4H bars, and the lit button names them.
    await button("6 months").click();
    await expect(iv(page)).toHaveText("BTCUSDT · 4H", { timeout: 30_000 });
    await expect(button("6 months")).toHaveAttribute("aria-pressed", "true");
    await expect(range.getByText("4H", { exact: true }).first()).toBeVisible();
    // ...and the other tooltips now speak for 4H bars: a day is only 6 of them.
    await expect(button("1 day")).toHaveAttribute("title", "1 day · switches to 5m bars");
    await expect(button("1 month")).toHaveAttribute("title", "1 month · stays on 4H bars");
  });
});
