import { describe, expect, it } from "vitest";
import { passwordResetEmail, verifyEmailEmail } from "./templates.js";

/** Security S2: a stranger-chosen display name must not put a URL or markup into someone else's mail. */
const LINK = "https://app.depthwise.example/reset#token=abc";
const NAMES = [
  "Click http://evil.example to claim",
  "Win now at www.evil.example/prize",
  "Pay evil.example/x today",
  "Claim at hxxps://evil.example",
  "<b>Click</b> <a href=\"http://evil.example\">here</a>",
  "ｈｔｔｐ：／／evil.example free",
  "Mail me at boss@evil.example",
];
const makers = [
  ["password reset", (name: string) => passwordResetEmail("v@example.com", name, LINK, 30)],
  ["verify email", (name: string) => verifyEmailEmail("v@example.com", name, LINK, 24)],
] as const;

describe.each(makers)("%s mail display name", (_label, make) => {
  it.each(NAMES)("cannot carry a URL or markup: %s", (name) => {
    const m = make(name);
    for (const part of [m.subject, m.text, m.html ?? ""]) {
      // The only address in the mail is our own link.
      const stripped = part.split(LINK).join("").split(encodeURI(LINK)).join("");
      expect(stripped).not.toMatch(/evil/i);
      expect(stripped).not.toMatch(/https?:|www\./i);
    }
    expect(m.text).not.toMatch(/<\/?[a-z]/i);
    expect(m.html ?? "").not.toMatch(/<\/?b>|<a href="http:\/\/evil/i);
  });

  it("keeps an ordinary name and caps a long one, with no line breaks", () => {
    expect(make("Asha Rao").text).toContain("Hi Asha Rao,");
    const long = make(`${"A".repeat(200)}\nBcc: x`).text.split("\n")[0];
    expect(long.length).toBeLessThanOrEqual(70);
    expect(make("   ").text).toContain("Hi there,");
  });
});
