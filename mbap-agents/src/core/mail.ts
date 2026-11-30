import { appendFileSync, mkdirSync } from "node:fs";
import { audit } from "./audit.js";

export interface Mail { to: string; subject: string; body: string; html?: boolean; kind: "invoice" | "collection" | "report"; ref: string }

/**
 * Mail adapter. Sends through Microsoft 365 (Microsoft Graph, app-only) when configured:
 *   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MAIL_SENDER (the mailbox the mail comes from)
 * Otherwise (or when MAIL_DRY_RUN=1) it writes to data-out/outbox.jsonl and sends nothing.
 * The recipient is always chosen by code (billing contact on file, or the owner for reports), never by the model.
 */
const configured = () => !!(process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET && process.env.MAIL_SENDER) && process.env.MAIL_DRY_RUN !== "1";

let token: { value: string; expires: number } | null = null;
async function graphToken(): Promise<string> {
  if (token && token.expires > Date.now() + 60_000) return token.value;
  const res = await fetch(`https://login.microsoftonline.com/${process.env.MS_TENANT_ID}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.MS_CLIENT_ID!, client_secret: process.env.MS_CLIENT_SECRET!, scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
  });
  if (!res.ok) throw new Error(`Microsoft sign-in failed (${res.status}): check MS_TENANT_ID / MS_CLIENT_ID / MS_CLIENT_SECRET`);
  const j = (await res.json()) as { access_token: string; expires_in: number };
  token = { value: j.access_token, expires: Date.now() + j.expires_in * 1000 };
  return token.value;
}

export function resetMailTokenForTests() { token = null; }

export async function sendMail(m: Mail): Promise<string> {
  const id = `MAIL-${Date.now().toString(36)}`;
  if (configured()) {
    const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(process.env.MAIL_SENDER!)}/sendMail`, {
      method: "POST",
      headers: { authorization: `Bearer ${await graphToken()}`, "content-type": "application/json" },
      body: JSON.stringify({ message: { subject: m.subject, body: { contentType: m.html ? "HTML" : "Text", content: m.body }, toRecipients: [{ emailAddress: { address: m.to } }] }, saveToSentItems: true }),
    });
    if (res.status !== 202) throw new Error(`Microsoft Graph sendMail failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    audit({ type: "email_sent", via: "m365", id, to: m.to, kind: m.kind, ref: m.ref, subject: m.subject });
    return id;
  }
  mkdirSync("data-out", { recursive: true });
  appendFileSync("data-out/outbox.jsonl", JSON.stringify({ id, ts: new Date().toISOString(), ...m }) + "\n");
  audit({ type: "email_sent", via: "outbox-stub", id, to: m.to, kind: m.kind, ref: m.ref, subject: m.subject });
  return id;
}
