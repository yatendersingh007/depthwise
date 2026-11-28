import { expect, test, type Page } from "@playwright/test";
import { API_URL, openApp, uniqueEmail, waitForMail } from "./helpers";

const PASSWORD = "e2e correct horse 1";
const NEW_PASSWORD = "e2e battery staple 2";

async function openSignIn(page: Page) {
  await page.locator(".topbar").getByRole("button", { name: "Sign in" }).click();
  // The dialog's heading (its accessible name) follows the mode, so find it by its guest link.
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("button", { name: "Continue as guest" }) });
  await expect(dialog.getByRole("heading", { name: "Sign in to Depthwise" })).toBeVisible();
  return dialog;
}

test.describe("account", () => {
  test("empty Sign in and Register show the dialog's own inline errors, not the browser's bubble", async ({ page }) => {
    await openApp(page);
    const dialog = await openSignIn(page);
    await expect(dialog.locator("form")).toHaveJSProperty("noValidate", true);
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(dialog.getByRole("alert").filter({ hasText: "Fill in your email and password to continue." })).toBeVisible();
    await expect(dialog.getByText("Enter your email address")).toBeVisible();
    await expect(dialog.getByText("Enter your password")).toBeVisible();
    // No native "Please fill in this field": the inputs are not flagged by the browser.
    await expect(dialog.getByLabel("Email")).toHaveJSProperty("validationMessage", "");
    await expect(dialog.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");

    await dialog.getByRole("button", { name: "Create a free account" }).click();
    await expect(dialog.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await dialog.getByRole("button", { name: "Create account" }).click();
    await expect(dialog.getByText("Enter your email address")).toBeVisible();
    await expect(dialog.getByText("Choose a password")).toBeVisible();
    await dialog.getByLabel("Email").fill("someone@example.com");
    await dialog.getByPlaceholder("At least 8 characters").fill("short");
    await dialog.getByRole("button", { name: "Create account" }).click();
    await expect(dialog.getByText("Use at least 8 characters for your password.")).toBeVisible();
  });

  test("the mode-switch animation does not steal focus from a field the person is already typing in", async ({ page }) => {
    await openApp(page);
    const dialog = await openSignIn(page);
    await dialog.getByRole("button", { name: "Create a free account" }).click();
    const name = dialog.getByLabel("Display name");
    // The field appears while the animation is still running (the submit button stays disabled until it ends).
    await expect(name).toBeVisible();
    await name.click();
    await name.pressSequentially("Ada");
    // The animation ends (the submit button is enabled again) and used to move focus to Email.
    await expect(dialog.getByRole("button", { name: "Create account" })).toBeEnabled();
    // Deliberate negative wait: the old bug moved focus to Email just after the animation ended, so give a regression
    // time to happen before asserting that focus stayed in the Display name field.
    await page.waitForTimeout(300);
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("Ada");
    await expect(dialog.getByLabel("Email")).toHaveValue("");
  });

  test("sign up, confirm the email, forget and reset the password", async ({ page, browser, request }) => {
    const email = uniqueEmail("signup");
    await openApp(page);

    // --- Sign up -------------------------------------------------------------------------
    const started = Date.now();
    let dialog = await openSignIn(page);
    await dialog.getByRole("button", { name: "Create a free account" }).click();
    await expect(dialog.getByRole("heading", { name: "Create your account" })).toBeVisible();
    await dialog.getByLabel("Display name").fill("E2E Trader");
    await dialog.getByLabel("Email").fill(email);
    await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await dialog.getByRole("button", { name: "Create account" }).click();
    await expect(page.getByRole("heading", { name: /You're in/ })).toBeVisible();
    const account = page.locator(".topbar").getByRole("button", { name: /^Account: E2E Trader/ });
    await expect(account).toBeVisible({ timeout: 30_000 });
    await expect(account).toHaveAttribute("aria-label", /Email not confirmed/);

    // --- Confirm the email from the mailed link -------------------------------------------
    const confirm = await waitForMail(request, email, /confirm/i, started - 1000);
    expect(confirm.link).toMatch(/\/verify-email#token=/);
    await page.goto(confirm.link!);
    await expect(page.getByRole("heading", { name: "Email confirmed" })).toBeVisible();
    await expect(page.getByText(`${email} is confirmed`)).toBeVisible();
    await page.getByRole("link", { name: "Open Depthwise" }).click();
    await expect(page.locator(".topbar").getByRole("button", { name: /^Account: E2E Trader/ })).not.toHaveAttribute("aria-label", /Email not confirmed/, {
      timeout: 60_000,
    });

    // --- Forgot password, as a guest in a fresh browser --------------------------------------
    const guest = await browser.newContext();
    const other = await guest.newPage();
    await openApp(other);
    const asked = Date.now();
    dialog = await openSignIn(other);
    await dialog.getByRole("button", { name: "Forgot password?" }).click();
    await expect(dialog.getByRole("heading", { name: "Get a new password" })).toBeVisible();
    await dialog.getByLabel("Email").fill(email);
    await dialog.getByRole("button", { name: "Email me a link" }).click();
    await expect(dialog.getByText("Check your inbox")).toBeVisible();

    const reset = await waitForMail(request, email, /new .*password/i, asked - 1000);
    expect(reset.link).toMatch(/\/reset-password#token=/);
    await other.goto(reset.link!);
    await expect(other.getByRole("heading", { name: "Choose a new password" })).toBeVisible();
    await expect(other.getByLabel("Account")).toHaveValue(email);
    await other.getByRole("textbox", { name: /^New password/ }).fill(NEW_PASSWORD);
    await other.getByRole("textbox", { name: /^Type it again/ }).fill(NEW_PASSWORD);
    await other.getByRole("button", { name: "Save new password" }).click();
    await expect(other.getByRole("heading", { name: "Password updated" })).toBeVisible();
    // The link is single use.
    await other.reload();
    await expect(other.getByRole("heading", { name: "Choose a new password" })).toHaveCount(0);
    await guest.close();

    // --- The new password works and the old one does not ---------------------------------------
    const oldLogin = await request.post(`${API_URL}/api/auth/login`, { data: { email, password: PASSWORD }, headers: { origin: `http://localhost:${process.env.E2E_WEB_PORT ?? 3100}` } });
    expect(oldLogin.status()).toBe(401);

    const fresh = await browser.newContext();
    const signin = await fresh.newPage();
    await openApp(signin);
    dialog = await openSignIn(signin);
    await dialog.getByLabel("Email").fill(email);
    await dialog.getByLabel("Password", { exact: true }).fill(NEW_PASSWORD);
    await dialog.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(signin.locator(".topbar").getByRole("button", { name: /^Account: E2E Trader/ })).toBeVisible({ timeout: 30_000 });
    await fresh.close();
  });
});
