import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { openApp } from "./helpers";

/**
 * Simulates the backend going away by closing the page's market socket and refusing new ones, so the
 * suite's own API (shared with other specs) stays up.
 */
async function controllableSocket(page: Page) {
  const open = new Set<WebSocketRoute>();
  const state = { down: false };
  await page.routeWebSocket(/\/ws$/, (ws) => {
    if (state.down) {
      void ws.close();
      return;
    }
    const server = ws.connectToServer();
    open.add(ws);
    ws.onClose(() => open.delete(ws));
    void server;
  });
  return {
    drop() {
      state.down = true;
      for (const ws of open) void ws.close();
    },
    restore() {
      state.down = false;
    },
  };
}

const pill = (page: Page) => page.locator(".topbar .conn-pill");

test.describe("reconnecting indicator", () => {
  test("appears after a short grace period, keeps the last price, and clears when the socket is back", async ({ page }) => {
    const socket = await controllableSocket(page);
    await openApp(page);
    const price = page.locator(".topbar .quote-price");
    await expect(page.locator(".topbar .quote [data-feed-badge]")).toContainText("LIVE");
    await expect(pill(page)).toHaveCount(0);
    const before = (await price.textContent()) ?? "";
    expect(before).toMatch(/\d/);

    socket.drop();
    await expect(page.locator(".topbar .status")).toHaveClass(/status-(closed|connecting)/);
    // Inside the grace period nothing shows.
    // Deliberate negative wait: asserts that something does NOT appear, so it needs time to pass. 1 s is well inside the
    // pill's grace period; there is no state to wait for.
    await page.waitForTimeout(1000);
    await expect(pill(page)).toHaveCount(0);

    await expect(pill(page)).toBeVisible({ timeout: 6000 });
    await expect(pill(page)).toHaveText("Reconnecting...");
    // The last price stays on screen (never "--" or a skeleton) while the socket is down.
    await expect(price).toHaveText(before);

    socket.restore();
    await expect(pill(page)).toHaveCount(0, { timeout: 25_000 });
    await expect(page.locator(".topbar .status")).toHaveClass(/status-open/);
  });

  test("a brief blip shows nothing", async ({ page }) => {
    const socket = await controllableSocket(page);
    await openApp(page);
    await expect(page.locator(".topbar .status")).toHaveClass(/status-open/);

    socket.drop();
    socket.restore();
    await expect(page.locator(".topbar .status")).toHaveClass(/status-(closed|connecting)/);
    // The socket reopens after about a second, well inside the grace period.
    await expect(page.locator(".topbar .status")).toHaveClass(/status-open/, { timeout: 5000 });
    // Deliberate negative wait: the pill must not show after the blip either, so let more than the grace period pass
    // (the reconnect above already finished); there is no state to wait for.
    await page.waitForTimeout(2500);
    await expect(pill(page)).toHaveCount(0);
  });
});
