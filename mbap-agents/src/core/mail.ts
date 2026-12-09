import { appendFileSync, mkdirSync } from "node:fs";
import { audit } from "./audit.js";
import { DATA_DIR } from "./persist.js";
import { recordUsage } from "./usage.js";
import { getSettings } from "./settings.js";
import { scrubOutbound } from "./supplierSecrecy.js";
import { checkGate, type Gate } from "./outgate.js";

export interface Mail { to: string; subject: string; body: string; html?: boolean; kind: "invoice" | "collection" | "report" | "outreach" | "onbehalf" | "care" | "procurement" | "logistics"; ref: string;
  /** Mailbox to send from (the owner's, for on-behalf mail). Defaults to MAIL_SENDER. Must be inside the app's Exchange access policy. */
  from?: string; /** visible copy (set by the caller only) */ cc?: string[]; bcc?: string[]; /** where "Reply" goes (e.g. the client, on our own record copy of a web request) */ replyTo?: string; attachments?: { name: string; contentType: string; bytes: Buffer }[];
  /** who this is for: checked by the outgoing gate (outgate.ts) before anything is sent */ gate: Gate }

/**
 * Mail adapter. Sends through Microsoft 365 (Microsoft Graph, app-only) when configured:
 *   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MAIL_SENDER (the mailbox the mail comes from)
 * Otherwise (or when MAIL_DRY_RUN=1) it writes to data-out/outbox.jsonl and sends nothing.
 * The recipient is always chosen by code (billing contact on file, or the owner for reports), never by the model.
 */
export const graphConfigured = () => !!(process.env.MS_TENANT_ID && process.env.MS_CLIENT_ID && process.env.MS_CLIENT_SECRET && process.env.MAIL_SENDER) && process.env.MAIL_DRY_RUN !== "1";
const configured = graphConfigured;

let token: { value: string; expires: number } | null = null;
export async function graphToken(): Promise<string> {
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

/** The owner gets a hidden copy (Bcc) of every email the agents send (never on his own reports, never twice): clients never see the owner's address. */
function withOwnerCc(m: Mail): Mail {
  const o = getSettings().ownerEmail.trim().toLowerCase(); if (!o || m.kind === "report") return m;
  const have = [m.to, ...(m.cc ?? []), ...(m.bcc ?? [])].map((x) => x.toLowerCase()); if (have.includes(o)) return m;
  return { ...m, bcc: [...(m.bcc ?? []), o] };
}
export async function sendMail(m0: Mail): Promise<string> {
  checkGate(m0.gate, m0.to, "email", `${m0.kind} ${m0.ref}`);
  // house rule: no supplier is ever named to anyone but the owner (a supplier may see its own details)
  const m = withOwnerCc({ ...m0, subject: scrubOutbound(m0.subject, m0.to, "email", true), body: scrubOutbound(m0.body, m0.to, "email") });
  recordUsage({ type: "email_sent", qty: 1, ...(m0.gate?.quoteId ? { ref: m0.gate.quoteId } : {}) });
  const id = `MAIL-${Date.now().toString(36)}`;
  if (configured()) {
    const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(m.from ?? process.env.MAIL_SENDER!)}/sendMail`, {
      method: "POST",
      headers: { authorization: `Bearer ${await graphToken()}`, "content-type": "application/json" },
      body: JSON.stringify({ message: { subject: m.subject, body: { contentType: m.html ? "HTML" : "Text", content: m.body }, toRecipients: [{ emailAddress: { address: m.to } }], ...(m.replyTo ? { replyTo: [{ emailAddress: { address: m.replyTo } }] } : {}), ...(m.attachments?.length ? { attachments: m.attachments.map((a) => ({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.name, contentType: a.contentType, contentBytes: a.bytes.toString("base64") })) } : {}), ...(m.cc?.length ? { ccRecipients: m.cc.map((a) => ({ emailAddress: { address: a } })) } : {}), ...(m.bcc?.length ? { bccRecipients: m.bcc.map((a) => ({ emailAddress: { address: a } })) } : {}) }, saveToSentItems: true }),
    });
    if (res.status !== 202) throw new Error(`Microsoft Graph sendMail failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    audit({ type: "email_sent", via: "m365", id, to: m.to, kind: m.kind, ref: m.ref, subject: m.subject });
    return id;
  }
  mkdirSync(DATA_DIR(), { recursive: true });
  appendFileSync(`${DATA_DIR()}/outbox.jsonl`, JSON.stringify({ id, ts: new Date().toISOString(), ...m, gate: undefined, attachments: m.attachments?.map((a) => ({ name: a.name, bytes: a.bytes.length })) }) + "\n");
  audit({ type: "email_sent", via: "outbox-stub", id, to: m.to, kind: m.kind, ref: m.ref, subject: m.subject });
  return id;
}
