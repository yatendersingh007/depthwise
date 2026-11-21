import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import { isIP } from "node:net";

/**
 * SSRF protection for user-supplied webhook URLs: only public unicast addresses may be
 * contacted. The check runs inside the socket's DNS lookup (see `safeLookup`), so the
 * address that is validated is the one connected to (no DNS-rebinding window).
 */

function ipv4Blocked(ip: string): boolean {
  const [a, b, c] = ip.split(".").map(Number);
  return (
    a === 0 || // "this" network
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) || // IETF assignments, TEST-NET-1
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // multicast, reserved, broadcast
  );
}

/** Expands an IPv6 address to 8 hextets (handles "::" and an embedded IPv4 tail). */
function ipv6Hextets(ip: string): number[] | null {
  let s = ip.toLowerCase().split("%")[0];
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (v4) {
    const [a, b, c, d] = v4[1].split(".").map(Number);
    s = s.slice(0, -v4[1].length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined && tail !== "" ? tail.split(":") : [];
  const fill = s.includes("::") ? 8 - h.length - t.length : 0;
  const parts = [...h, ...Array(Math.max(fill, 0)).fill("0"), ...t].map((x) => parseInt(x, 16));
  return parts.length === 8 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? parts : null;
}

function ipv6Blocked(ip: string): boolean {
  const x = ipv6Hextets(ip);
  if (!x) return true;
  const embeddedV4 = () => `${x[6] >> 8}.${x[6] & 255}.${x[7] >> 8}.${x[7] & 255}`;
  if (x.slice(0, 7).every((n) => n === 0)) return true; // :: and ::1 (also deprecated IPv4-compatible)
  if (x.slice(0, 5).every((n) => n === 0) && x[5] === 0xffff) return ipv4Blocked(embeddedV4()); // IPv4-mapped
  if (x[0] === 0x64 && x[1] === 0xff9b) return ipv4Blocked(embeddedV4()); // NAT64
  if (x[0] === 0x2002) return ipv4Blocked(`${x[1] >> 8}.${x[1] & 255}.${x[2] >> 8}.${x[2] & 255}`); // 6to4
  return (
    (x[0] & 0xfe00) === 0xfc00 || // unique local
    (x[0] & 0xffc0) === 0xfe80 || // link-local
    (x[0] & 0xffc0) === 0xfec0 || // site-local (deprecated)
    (x[0] & 0xff00) === 0xff00 || // multicast
    (x[0] === 0x2001 && x[1] === 0x0db8) || // documentation
    (x[0] === 0x2001 && x[1] < 0x0200) // Teredo, ORCHID and other IETF special purpose
  );
}

/** True for any address a webhook must not reach (private, loopback, link-local, multicast, reserved). */
export function isBlockedAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return ipv4Blocked(ip);
  if (family === 6) return ipv6Blocked(ip);
  return true;
}

export class BlockedAddressError extends Error {
  constructor(host: string) {
    super(`Webhook host ${host} resolves to a private or reserved address`);
    this.name = "BlockedAddressError";
  }
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** Drop-in for `http.request({ lookup })` that refuses blocked addresses. */
export function safeLookup(hostname: string, options: object, callback: LookupCallback): void {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, []);
    const list = addresses as LookupAddress[];
    if (list.length === 0 || list.some((a) => isBlockedAddress(a.address))) {
      return callback(Object.assign(new BlockedAddressError(hostname), { code: "EBLOCKED" }), []);
    }
    const wantsAll = (options as { all?: boolean }).all === true;
    if (wantsAll) callback(null, list);
    else callback(null, list[0].address, list[0].family);
  });
}

/**
 * Validates a webhook URL's shape before saving it: http(s), no credentials, a hostname that is not
 * an IP literal in a blocked range and not obviously local. DNS is re-checked at send time.
 */
export function webhookUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "Enter a full URL, e.g. https://example.com/hook";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "Webhook URL must use http or https";
  if (url.username || url.password) return "Webhook URL must not contain credentials";
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && isBlockedAddress(host)) return "Webhook URL points to a private or reserved address";
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    return "Webhook URL points to a local host";
  }
  return null;
}
