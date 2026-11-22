import type { CheckoutSession, RazorpayHandlerResponse } from "./billing";

/**
 * The two payment providers' browser checkouts, loaded on demand: no provider script is fetched
 * until the user presses Upgrade. Their origins are allowed in lib/csp.ts (PAYMENT_ORIGINS).
 */
export const RAZORPAY_CHECKOUT_JS = "https://checkout.razorpay.com/v1/checkout.js";
export const PADDLE_JS = "https://cdn.paddle.com/paddle/v2/paddle.js";

const loading = new Map<string, Promise<void>>();

/** Adds a provider script once; a failed load can be retried. */
export function loadScript(src: string, timeoutMs = 20_000): Promise<void> {
  const existing = loading.get(src);
  if (existing) return existing;
  const p = new Promise<void>((resolve, reject) => {
    const el = document.createElement("script");
    el.src = src;
    el.async = true;
    const timer = window.setTimeout(() => fail(new Error("timeout")), timeoutMs);
    const fail = (err: Error) => {
      window.clearTimeout(timer);
      el.remove();
      loading.delete(src);
      reject(err);
    };
    el.onload = () => {
      window.clearTimeout(timer);
      resolve();
    };
    el.onerror = () => fail(new Error("load failed"));
    document.head.appendChild(el);
  });
  loading.set(src, p);
  return p;
}

/** How a checkout ended, from the user's point of view. */
export type CheckoutOutcome =
  | { kind: "razorpay-paid"; response: RazorpayHandlerResponse }
  | { kind: "paddle-completed" }
  | { kind: "closed" }
  | { kind: "failed"; message: string };

// ---- Razorpay Checkout (checkout.js) ----

interface RazorpayInstance {
  open(): void;
  on(event: "payment.failed", cb: (resp: { error?: { description?: string } }) => void): void;
}
type RazorpayCtor = new (options: Record<string, unknown>) => RazorpayInstance;

/** The accent as a hex colour for Razorpay's theme option (it takes hex only); undefined otherwise. */
function accentHex(): string | undefined {
  const v = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  return /^#[0-9a-f]{3,8}$/i.test(v) ? v : undefined;
}

async function openRazorpay(s: Extract<CheckoutSession, { provider: "razorpay" }>, description: string): Promise<CheckoutOutcome> {
  await loadScript(RAZORPAY_CHECKOUT_JS);
  const Razorpay = (window as unknown as { Razorpay?: RazorpayCtor }).Razorpay;
  if (!Razorpay) throw new Error("Razorpay Checkout did not load");
  return new Promise<CheckoutOutcome>((resolve) => {
    let lastError: string | null = null;
    let settled = false;
    const done = (o: CheckoutOutcome) => {
      if (!settled) {
        settled = true;
        resolve(o);
      }
    };
    const color = accentHex();
    const rzp = new Razorpay({
      key: s.keyId,
      subscription_id: s.subscriptionId,
      name: "Depthwise",
      description,
      prefill: s.prefill,
      ...(color ? { theme: { color } } : {}),
      handler: (response: RazorpayHandlerResponse) => done({ kind: "razorpay-paid", response }),
      modal: {
        // Closing after a failed attempt is a failure; closing before paying is just "closed".
        ondismiss: () => done(lastError ? { kind: "failed", message: lastError } : { kind: "closed" }),
      },
    });
    // Razorpay keeps its window open after a failed attempt so the user can retry.
    rzp.on("payment.failed", (resp) => {
      lastError = `The payment didn't go through${resp.error?.description ? `: ${resp.error.description}` : ""}. You haven't been charged.`;
    });
    rzp.open();
  });
}

// ---- Paddle Billing (Paddle.js v2 overlay) ----

interface PaddleEvent {
  name?: string;
  error?: { detail?: string };
}
interface PaddleGlobal {
  Environment: { set(env: "sandbox"): void };
  Initialize(options: { token: string; eventCallback: (e: PaddleEvent) => void }): void;
  Checkout: { open(options: Record<string, unknown>): void };
}

/** Paddle.Initialize may run once per page, so events go through a handler swapped per checkout. */
let paddleReady: string | null = null;
let onPaddleEvent: ((e: PaddleEvent) => void) | null = null;

async function openPaddle(s: Extract<CheckoutSession, { provider: "paddle" }>): Promise<CheckoutOutcome> {
  await loadScript(PADDLE_JS);
  const Paddle = (window as unknown as { Paddle?: PaddleGlobal }).Paddle;
  if (!Paddle) throw new Error("Paddle.js did not load");
  if (paddleReady !== s.clientToken) {
    if (s.environment === "sandbox") Paddle.Environment.set("sandbox");
    Paddle.Initialize({ token: s.clientToken, eventCallback: (e) => onPaddleEvent?.(e) });
    paddleReady = s.clientToken;
  }
  return new Promise<CheckoutOutcome>((resolve) => {
    let completed = false;
    let lastError: string | null = null;
    onPaddleEvent = (e) => {
      switch (e.name) {
        case "checkout.completed":
          completed = true;
          onPaddleEvent = null;
          resolve({ kind: "paddle-completed" });
          break;
        case "checkout.payment.failed":
          lastError = "The payment didn't go through. You haven't been charged.";
          break;
        case "checkout.error":
          onPaddleEvent = null;
          resolve({ kind: "failed", message: e.error?.detail ? `Checkout error: ${e.error.detail}` : "Checkout couldn't start. Try again in a moment." });
          break;
        case "checkout.closed":
          if (!completed) {
            onPaddleEvent = null;
            resolve(lastError ? { kind: "failed", message: lastError } : { kind: "closed" });
          }
          break;
      }
    };
    const theme = document.documentElement.dataset.theme === "light" ? "light" : "dark";
    Paddle.Checkout.open({
      items: [{ priceId: s.priceId, quantity: 1 }],
      customer: { email: s.customerEmail },
      customData: s.customData,
      settings: { displayMode: "overlay", theme, allowLogout: false },
    });
  });
}

/** Opens the session's provider checkout and resolves when the user finishes or leaves it. */
export function openCheckout(session: CheckoutSession, description: string): Promise<CheckoutOutcome> {
  return session.provider === "razorpay" ? openRazorpay(session, description) : openPaddle(session);
}
