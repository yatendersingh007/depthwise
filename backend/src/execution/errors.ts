/**
 * Exchange failures, classified so callers know whether an order may have gone through:
 *   rejected   the exchange refused the request; nothing happened
 *   unknown    timeout / network / 5xx / -1007; the order may or may not exist
 *   auth       key, signature, permission or IP whitelist problem
 *   rate_limit 429 / 418
 */
export type ExchangeErrorKind = "rejected" | "unknown" | "auth" | "rate_limit";

export class ExchangeError extends Error {
  constructor(
    readonly kind: ExchangeErrorKind,
    message: string,
    /** Binance error code (negative), when there is one. */
    readonly code?: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ExchangeError";
  }

  /** HTTP status for our API response. */
  get status(): number {
    if (this.kind === "auth") return 400;
    if (this.kind === "rate_limit") return 429;
    if (this.kind === "unknown") return 504;
    return 422;
  }
}

/** Plain-language messages for the codes users actually hit. */
const MESSAGES: Record<number, string> = {
  [-1003]: "Too many requests to the exchange; wait a moment and try again",
  [-1007]: "The exchange timed out; the order status is unknown, check your open orders",
  [-1013]: "The order does not meet the symbol's trading rules (price, quantity or value)",
  [-1015]: "Too many new orders; wait a moment and try again",
  [-1021]: "Request timestamp rejected; the server clock is being re-synced, try again",
  [-1022]: "Signature rejected: the API secret does not match this key",
  [-1100]: "The exchange rejected a parameter",
  [-1102]: "A required order field is missing",
  [-1111]: "Too many decimal places for this symbol",
  [-1121]: "Unknown symbol on this exchange",
  [-2010]: "The exchange rejected the order",
  [-2011]: "The exchange could not cancel the order",
  [-2013]: "Order not found (already filled or cancelled?)",
  [-2014]: "The API key format is invalid",
  [-2015]: "API key rejected: check the key, its trading permission and IP whitelist",
  [-2026]: "This order type cannot be replaced",
};

const AUTH_CODES = new Set([-1022, -2014, -2015]);
const RATE_CODES = new Set([-1003, -1015]);

/** Common -2010 reasons, made readable. Binance puts the reason in `msg`. */
function rejectionDetail(msg: string): string | undefined {
  if (/insufficient balance/i.test(msg)) return "Insufficient balance for this order";
  if (/immediately (match|trigger)/i.test(msg)) return "The order would execute immediately; move the price to the other side of the market";
  if (/duplicate order/i.test(msg)) return "Duplicate order id";
  if (/market is closed/i.test(msg)) return "The market is closed";
  return undefined;
}

export function fromBinance(status: number, body: unknown, retryAfterSec?: number): ExchangeError {
  const code = typeof body === "object" && body && "code" in body && typeof body.code === "number" ? body.code : undefined;
  const msg = typeof body === "object" && body && "msg" in body && typeof body.msg === "string" ? body.msg : "";
  const retryAfterMs = retryAfterSec && retryAfterSec > 0 ? retryAfterSec * 1000 : undefined;

  if (status === 429 || status === 418 || (code !== undefined && RATE_CODES.has(code))) {
    return new ExchangeError("rate_limit", status === 418 ? "This server's IP is temporarily banned by the exchange for exceeding rate limits" : MESSAGES[-1003], code, retryAfterMs);
  }
  if (status >= 500 || code === -1007) return new ExchangeError("unknown", MESSAGES[-1007], code);
  if (code !== undefined && AUTH_CODES.has(code)) return new ExchangeError("auth", MESSAGES[code], code);
  if (status === 401 || status === 403) return new ExchangeError("auth", MESSAGES[-2015], code);

  // Cancel-replace (409): the old order may be gone even though the new one failed.
  const data = typeof body === "object" && body && "data" in body ? (body.data as { cancelResult?: string; newOrderResponse?: { msg?: string } }) : undefined;
  if (data?.cancelResult === "SUCCESS") {
    const why = data.newOrderResponse?.msg ? `: ${rejectionDetail(data.newOrderResponse.msg) ?? data.newOrderResponse.msg}` : "";
    return new ExchangeError("rejected", `The original order was cancelled, but its replacement was rejected${why}`, code);
  }

  const base = code !== undefined ? MESSAGES[code] : undefined;
  const detail = rejectionDetail(msg);
  const message = detail ?? (base && msg ? `${base}: ${msg}` : (base ?? (msg || `Exchange error ${status}`)));
  return new ExchangeError("rejected", message, code);
}
