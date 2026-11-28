import fs from "node:fs";
import path from "node:path";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

/** The e2e backend (playwright.config.ts starts it with NODE_ENV=test). */
export const API_URL = `http://localhost:${process.env.E2E_API_PORT ?? 4100}`;

/** Where the QA screenshots go: ../qa-shots/v6 next to the repo, or E2E_SHOTS_DIR. */
export const SHOTS_DIR = process.env.E2E_SHOTS_DIR ?? path.resolve(__dirname, "../../qa-shots/v6");

export async function shot(page: Page, name: string, opts: { fullPage?: boolean; locator?: Locator } = {}) {
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${name}.png`);
  if (opts.locator) await opts.locator.screenshot({ path: file });
  else await page.screenshot({ path: file, fullPage: opts.fullPage });
  return file;
}

/** The first chart cell. */
export const cell = (page: Page, i = 0) => page.locator(`[data-cell="${i}"]`);

/** The OHLC legend of a chart cell. */
export const legend = (page: Page, i = 0) => cell(page, i).locator(".chart-wrap > .legend");

/** The LIVE / DELAYED badge in a chart legend. */
export const legendFeedBadge = (page: Page, i = 0) => legend(page, i).locator("[data-feed-badge] .badge, [data-feed-badge] [role=img]");

/** Opens the app and waits until the first chart has candles and a legend. */
export async function openApp(page: Page, url = "/") {
  await page.goto(url);
  await expect(legend(page)).toBeVisible({ timeout: 90_000 });
  // The chart's own canvas is drawn (lightweight-charts renders into <canvas> elements).
  await expect(cell(page).locator(".chart canvas").first()).toBeVisible();
}

/** The main price pane's canvas box, for clicking at chart coordinates. */
export async function chartBox(page: Page, i = 0) {
  const box = await cell(page, i).locator(".chart").boundingBox();
  if (!box) throw new Error("chart has no box");
  return box;
}

/**
 * Lets a chart cell publish its geometry hook (frontend/src/lib/chartTestApi.ts) in a production
 * build: the app marks itself as an e2e run through `data-e2e="1"` on <html>. Call before opening.
 */
export async function enableChartTestHooks(page: Page) {
  await page.addInitScript(() => {
    const mark = () => document.documentElement?.setAttribute("data-e2e", "1");
    mark();
    document.addEventListener("DOMContentLoaded", mark);
  });
}

export interface OutboxMessage {
  to: string;
  subject: string;
  text: string;
  link: string | null;
  sentAt: number;
}

/** Waits for an account email to `to` whose subject matches, via the test-only outbox endpoint. */
export async function waitForMail(request: APIRequestContext, to: string, subject: RegExp, after = 0): Promise<OutboxMessage> {
  let found: OutboxMessage | undefined;
  await expect
    .poll(
      async () => {
        const res = await request.get(`${API_URL}/api/test/mail?to=${encodeURIComponent(to)}`);
        expect(res.ok(), "GET /api/test/mail needs the backend started with NODE_ENV=test").toBeTruthy();
        const { messages } = (await res.json()) as { messages: OutboxMessage[] };
        found = messages.find((m) => subject.test(m.subject) && m.sentAt >= after);
        return !!found;
      },
      { timeout: 20_000, message: `mail to ${to} matching ${subject}` },
    )
    .toBe(true);
  return found!;
}

/** A unique address per run, so the suite can run against a reused database. */
export const uniqueEmail = (tag: string) => `e2e-${tag}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}@example.com`;

/** Selects a sidebar tab, through the overflow menu when the strip has no room for it. */
export async function openSidebarTab(page: Page, name: RegExp | string) {
  const strip = page.getByRole("tablist", { name: "Sidebar" });
  const tab = strip.getByRole("tab", { name });
  await tab.scrollIntoViewIfNeeded();
  await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}

/** Opens a bottom (dock) panel tab. */
export async function openDockTab(page: Page, name: RegExp | string) {
  const tab = page.getByRole("tablist", { name: "Bottom panels" }).getByRole("tab", { name });
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
  await expect(tab).toHaveAttribute("aria-selected", "true");
}
