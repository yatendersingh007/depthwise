import path from "node:path";
import { defineConfig } from "@playwright/test";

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
 */
// Several worktrees can run the suite side by side: give each its own ports (E2E_API_PORT / E2E_WEB_PORT)
// and build with NEXT_PUBLIC_API_URL=http://localhost:<api port>; otherwise one run reuses another's servers.
const API_PORT = Number(process.env.E2E_API_PORT ?? 4100);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3100);
const API_URL = `http://localhost:${API_PORT}`;
const WEB_URL = `http://localhost:${WEB_PORT}`;
const CI = !!process.env.CI;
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
    {
      name: "api",
      command: "npm run start -w backend",
      url: `${API_URL}/health`,
      reuseExistingServer: !CI,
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
