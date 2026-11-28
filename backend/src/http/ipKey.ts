import { isIPv6 } from "node:net";

/**
 * The key a per-client budget is kept under. IPv4 is itself. An IPv4-mapped IPv6 address folds onto
 * its IPv4, and every IPv6 address collapses to its /64, the smallest block a provider hands to one
 * subscriber, so one connection cannot mint fresh budgets by varying the low 64 bits.
 */
export function ipKey(ip: string | undefined): string {
  if (!ip) return "unknown";
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) return mapped[1];
  const bare = ip.split("%")[0];
  if (!isIPv6(bare)) return ip;
  const [head, tail] = bare.split("::");
  const groups = (part: string | undefined) =>
    part ? part.split(":").flatMap((g) => (g.includes(".") ? ["0", "0"] : [g])) : [];
  const front = groups(head);
  const back = tail === undefined ? [] : groups(tail);
  const all = tail === undefined ? front : [...front, ...Array<string>(Math.max(0, 8 - front.length - back.length)).fill("0"), ...back];
  return `${all.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(":")}::/64`;
}
