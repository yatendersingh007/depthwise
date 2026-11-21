import { createHmac } from "node:crypto";

export type Params = Record<string, string | number | boolean | undefined>;

/** URL query string in insertion order, skipping undefined values (Binance signs exactly what is sent). */
export function toQuery(params: Params): string {
  return Object.entries(params)
    .filter((e): e is [string, string | number | boolean] => e[1] !== undefined)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join("&");
}

/** HMAC-SHA256 of the query string, hex encoded (Binance SIGNED endpoints). */
export function sign(query: string, secret: string): string {
  return createHmac("sha256", secret).update(query).digest("hex");
}

/** `query&signature=…` with timestamp and recvWindow appended. */
export function signedQuery(params: Params, secret: string, timestamp: number, recvWindow: number): string {
  const query = toQuery({ ...params, recvWindow, timestamp });
  return `${query}&signature=${sign(query, secret)}`;
}
