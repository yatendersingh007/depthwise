import type { MailMessage } from "./types.js";

/**
 * Account emails. Fixed wording with only the recipient's display name and our own link filled
 * in, so nothing a stranger typed can be mailed to someone else.
 */

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Display names are user-chosen: drop control characters and keep them short. */
const cleanName = (name: string) => name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60) || "there";

function layout(heading: string, paragraphs: string[], link: string, button: string, footer: string): string {
  const p = (t: string) => `<p style="margin:0 0 16px;font:15px/1.5 -apple-system,Segoe UI,sans-serif;color:#1f2430">${t}</p>`;
  return [
    `<!doctype html><html><body style="margin:0;padding:24px;background:#f4f5f8">`,
    `<div style="max-width:520px;margin:0 auto;padding:28px;border-radius:16px;background:#ffffff">`,
    `<h1 style="margin:0 0 16px;font:700 20px/1.3 -apple-system,Segoe UI,sans-serif;color:#1f2430">${escapeHtml(heading)}</h1>`,
    ...paragraphs.map((t) => p(escapeHtml(t))),
    `<p style="margin:24px 0"><a href="${escapeHtml(link)}" style="display:inline-block;padding:12px 20px;border-radius:10px;background:#1f2430;color:#ffffff;font:600 15px -apple-system,Segoe UI,sans-serif;text-decoration:none">${escapeHtml(button)}</a></p>`,
    p(`Or paste this address into your browser:<br><span style="word-break:break-all;color:#4a5160">${escapeHtml(link)}</span>`),
    `<p style="margin:24px 0 0;font:13px/1.5 -apple-system,Segoe UI,sans-serif;color:#6b7280">${escapeHtml(footer)}</p>`,
    `</div></body></html>`,
  ].join("");
}

export function passwordResetEmail(to: string, name: string, link: string, ttlMinutes: number): MailMessage {
  const hi = `Hi ${cleanName(name)},`;
  const body = `Someone asked to reset the password for the Depthwise account with this address. The link works once, for ${ttlMinutes} minutes.`;
  const footer = "If you didn't ask for this, ignore this email: your password stays as it is.";
  return {
    to,
    subject: "Choose a new Depthwise password",
    text: `${hi}\n\n${body}\n\nChoose a new password:\n${link}\n\n${footer}\n`,
    html: layout("Choose a new password", [hi, body], link, "Choose a new password", footer),
  };
}

export function verifyEmailEmail(to: string, name: string, link: string, ttlHours: number): MailMessage {
  const hi = `Hi ${cleanName(name)},`;
  const body = `Confirm that this address belongs to your Depthwise account. The link works for ${ttlHours} hours.`;
  const footer = "If you didn't create a Depthwise account, ignore this email and nothing will happen.";
  return {
    to,
    subject: "Confirm your Depthwise email",
    text: `${hi}\n\n${body}\n\nConfirm your email:\n${link}\n\n${footer}\n`,
    html: layout("Confirm your email", [hi, body], link, "Confirm email", footer),
  };
}
