import path from "node:path";
import { defineConfig } from "@playwright/test";
import { FAKE_PADDLE } from "./e2e/fakeProviders";

/**
 * End-to-end suite (e2e/). Starts its own backend on 4100 and frontend on 3100, so it never
 * collides with `npm run dev` (4000/3000).
 *
 * - Locally the browser is the installed Chrome (`channel: "chrome"`): nothing is downloaded.
 *   Set E2E_CHROME_PATH to use a specific executable instead.
 * - E2E_PROD=1 serves the frontend with `next start` (run `next build` first with
 *   NEXT_PUBLIC_API_URL=http://localhost:4100); otherwise `next dev`.
 * - The backend runs with NODE_ENV=test: account mail is also kept for GET /api/test/mail, and the
 *   auth rate limits are relaxed. Its database lives in e2e/.data (gitignored).
 * - E2E_BINANCE picks where market data comes from. "live" (the default) reads real Binance (or the
 *   mirrors CI sets through BINANCE_REST / BINANCE_WS). "fixture" starts e2e/fakeBinance/server.ts on
 *   E2E_FAKE_BINANCE_PORT (4299) as one more web server and points the backend's Binance, Bybit and OKX
 *   URLs at it: deterministic data, no market-data network, still one backend and no Dhan login.
 *   Add E2E_BLOCK_BACKEND_NET=1 to also send the backend's other outbound traffic into a proxy that refuses it
 *   (e2e/fakeBinance/denyProxy.ts, port 4298) and records the hosts in e2e/.data/denied-hosts.log.
 */
// Several worktrees can run the suite side by side: give each its own ports (E2E_API_PORT / E2E_WEB_PORT)
// and build with NEXT_PUBLIC_API_URL=http://localhost:<api port>; otherwise one run reuses another's servers.
const API_PORT = Number(process.env.E2E_API_PORT ?? 4100);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3100);
const API_URL = `http://localhost:${API_PORT}`;
const WEB_URL = `http://localhost:${WEB_PORT}`;
const CI = !!process.env.CI;
const FIXTURE = process.env.E2E_BINANCE === "fixture";
if (process.env.E2E_BINANCE && !["fixture", "live"].includes(process.env.E2E_BINANCE)) {
  throw new Error(`E2E_BINANCE must be "fixture" or "live", got "${process.env.E2E_BINANCE}"`);
}
const FAKE_PORT = Number(process.env.E2E_FAKE_BINANCE_PORT ?? 4299);
const FAKE_URL = `http://localhost:${FAKE_PORT}`;
const FAKE_WS = `ws://localhost:${FAKE_PORT}`;
// E2E_BLOCK_BACKEND_NET=1 (fixture mode): the backend's outbound traffic goes into a proxy that refuses it and logs the host.
const BLOCK_NET = FIXTURE && process.env.E2E_BLOCK_BACKEND_NET === "1";
const DENY_PORT = Number(process.env.E2E_DENY_PROXY_PORT ?? 4298);
const DENY_LOG = path.resolve(__dirname, "e2e/.data/denied-hosts.log");
const PROD = process.env.E2E_PROD === "1";
const dataDir = path.resolve(__dirname, "e2e/.data");
const chromePath = process.env.E2E_CHROME_PATH;

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./e2e/.results",
  // One backend and one browser at a time: the suite shares a server and the dev machine is small.
  workers: 1,
  fullyParallel: false,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: CI ? [["list"], ["html", { outputFolder: "e2e/.report", open: "never" }]] : [["list"]],
  use: {
    baseURL: WEB_URL,
    ...(chromePath ? { launchOptions: { executablePath: chromePath } } : { channel: "chrome" }),
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    // The chart reads the clock for countdowns; keep pages in UTC so dates in assertions are stable.
    timezoneId: "UTC",
    locale: "en-US",
  },
  projects: [{ name: "chrome" }],
  webServer: [
    ...(FIXTURE
      ? [
          {
            name: "fake-binance",
            command: "npx tsx e2e/fakeBinance/server.ts",
            url: `${FAKE_URL}/health`,
            // Never adopt a server already on the port: it would not be this fake.
            reuseExistingServer: false,
            timeout: 30_000,
            stdout: "pipe" as const,
            env: { E2E_FAKE_BINANCE_PORT: String(FAKE_PORT) },
          },
        ]
      : []),
    ...(BLOCK_NET
      ? [
          {
            name: "deny-proxy",
            command: "npx tsx e2e/fakeBinance/denyProxy.ts",
            url: `http://localhost:${DENY_PORT}/health`,
            reuseExistingServer: false,
            timeout: 30_000,
            env: { E2E_DENY_PROXY_PORT: String(DENY_PORT), E2E_DENY_PROXY_LOG: DENY_LOG },
          },
        ]
      : []),
    {
      name: "api",
      command: "npm run start -w backend",
      url: `${API_URL}/health`,
      // In fixture mode a server already on the port is not wired to the fake: fail instead of reusing it.
      reuseExistingServer: !CI && !FIXTURE,
      timeout: 60_000,
      stdout: "pipe",
      env: {
        NODE_ENV: "test",
        PORT: String(API_PORT),
        FRONTEND_ORIGIN: WEB_URL,
        PUBLIC_API_URL: API_URL,
        DATA_DIR: dataDir,
        MAIL_PROVIDER: "console",
        // e2e must never log into the owner's Dhan account: each login cancels the live server's token.
        // Empty values beat backend/.env (--env-file does not override the process env) and count as unset.
        DHAN_CLIENT_ID: "",
        DHAN_PIN: "",
        DHAN_TOTP_SECRET: "",
        DHAN_API_KEY: "",
        DHAN_API_SECRET: "",
        ...(FIXTURE
          ? {
              // Every venue the backend can read in e2e answers from the fake; anything it does not model is a 404 it counts.
              BINANCE_REST: FAKE_URL,
              BINANCE_WS: `${FAKE_WS}/stream`,
              BINANCE_FUTURES_REST: FAKE_URL,
              BINANCE_FUTURES_WS: `${FAKE_WS}/fws`,
              BYBIT_REST: FAKE_URL,
              BYBIT_WS: `${FAKE_WS}/bybit`,
              OKX_REST: FAKE_URL,
              OKX_WS: `${FAKE_WS}/okx`,
              // No provider keys either: nothing else is reached.
              CMC_API_KEY: "",
              COINALYZE_API_KEY: "",
              FRED_API_KEY: "",
              EIA_API_KEY: "",
              ANTHROPIC_API_KEY: "",
              // Fake model for Ask AI: the analyst's OpenAI-compatible provider is the fake server (e2e/fakeBinance/server.ts),
              // reached over http://localhost (allowed outside production). The key is a made-up string.
              AI_PROVIDER: "custom",
              AI_BASE_URL: `${FAKE_URL}/ai/v1`,
              AI_API_KEY: "e2e-fake-ai-key",
              AI_MODEL: "e2e-fake-model",
              // Fake billing: checkout on, sandbox mode, Paddle (USD) with made-up values only. Paddle's checkout is
              // browser side (the spec answers paddle.js itself) and the server makes no Paddle call for it. Every
              // Razorpay and real Paddle setting is blanked so nothing from backend/.env can reach a provider.
              BILLING_ENABLED: "1",
              BILLING_SANDBOX: "1",
              PADDLE_CLIENT_TOKEN: FAKE_PADDLE.clientToken,
              PADDLE_PRICE_PRO: FAKE_PADDLE.priceId,
              PADDLE_WEBHOOK_SECRET: FAKE_PADDLE.webhookSecret,
              PADDLE_API_KEY: "",
              RAZORPAY_KEY_ID: "",
              RAZORPAY_KEY_SECRET: "",
              RAZORPAY_WEBHOOK_SECRET: "",
              RAZORPAY_PLAN_PRO: "",
              // Blocked-network proof: every outbound request except to localhost goes to the deny proxy (Node's fetch and
              // http honour these with NODE_USE_ENV_PROXY).
              ...(BLOCK_NET
                ? {
                    NODE_USE_ENV_PROXY: "1",
                    HTTPS_PROXY: `http://127.0.0.1:${DENY_PORT}`,
                    HTTP_PROXY: `http://127.0.0.1:${DENY_PORT}`,
                    NO_PROXY: "localhost,127.0.0.1,::1",
                  }
                : {}),
            }
          : {}),
      },
    },
    {
      name: "web",
      command: PROD ? `npx next start -p ${WEB_PORT}` : `npx next dev -p ${WEB_PORT}`,
      cwd: path.resolve(__dirname, "frontend"),
      url: WEB_URL,
      reuseExistingServer: !CI,
      timeout: 240_000,
      env: {
        NEXT_PUBLIC_API_URL: API_URL,
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
