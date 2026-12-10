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
  /** who this is for: checked by the outgoing gate (outgate.ts) before anything is sent */ gate: Gate;
  /** send as a reply to this message (the client's latest email), so every email about one enquiry stays in ONE thread. The reply comes from that mailbox. */
  thread?: Thread }
export interface Thread { mailbox: string; messageId: string; conversationId?: string; subject?: string }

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
const BOLD = /\*\*[^*\n]+\*\*|\{\{client\}\}/;
/** For the owner's own emails only: what the client wrote, shown at the top in a green box so a short message is not lost in a long email. */
export const clientWordsBlock = (text: string) => `\n\n{{client}}What they wrote:\n${text.trim().slice(0, 3000)}{{/client}}`;
/** Moves the client's words (clientWordsBlock) to the top of the email. */
export const clientWordsFirst = (body: string) => { const m = /\n*\{\{client\}\}[\s\S]*?\{\{\/client\}\}/.exec(body); return m ? `${m[0].trim()}\n\n${body.replace(m[0], "").trim()}` : body; };
/** Plain text as simple HTML: line breaks kept, and **words** in bold (the quotation's labels). Nothing else is interpreted. */
export function textToHtml(t: string): string {
  const esc = t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/\{\{client\}\}([\s\S]*?)\{\{\/client\}\}/g, '<div style="background:#e3f5e9;border-left:4px solid #11734b;padding:8px 12px;margin:0 0 12px;white-space:pre-wrap">$1</div>');
  return `<div style="font-family:Arial,sans-serif;font-size:14px;white-space:pre-wrap">${esc}</div>`;
}
/** While WhatsApp is not connected, the owner's emails never tell him to use it: clauses and sentences that mention it are taken out. */
export function withoutWhatsApp(t: string): string {
  if (process.env.WHATSAPP_TOKEN && (process.env.WHATSAPP_PHONE_ID || process.env.WHATSAPP_LINES)) return t;
  return t.split("\n").map((line) => { if (!/whatsapp/i.test(line)) return line;
    const l = line.replace(/\s*\([^()]*whatsapp[^()]*\)/gi, "") // "(email and WhatsApp)"
      .replace(/\b(?:on\s+|by\s+|via\s+)?WhatsApp\s+(?:or|and)\s+/gi, "") // "WhatsApp or the Quotes tab"
      .replace(/(^|[.!?]\s+)[^,.;!?]*\bWhatsApp\b[^,.;!?]*,\s*(?:or|and)\s+(\w)/gi, (_m, a, c) => `${a}${c.toUpperCase()}`) // "Reply YES on WhatsApp, or approve in tellus"
      .replace(/,?\s*\b(?:or|and)\s+[^,.;!?]*?\bWhatsApp\b/gi, ""); // "..., or reply YES on WhatsApp" / "by email or WhatsApp"
    return l.split(/(?<=[.!?])\s+/).filter((x) => !/whatsapp/i.test(x)).join(" "); }).join("\n").replace(/\n{3,}/g, "\n\n");
}
export async function sendMail(m0: Mail): Promise<string> {
  checkGate(m0.gate, m0.to, "email", `${m0.kind} ${m0.ref}`);
  if (m0.gate?.audience === "owner") m0 = { ...m0, subject: withoutWhatsApp(m0.subject), body: withoutWhatsApp(m0.body) };
  // house rule: no supplier is ever named to anyone but the owner (a supplier may see its own details)
  const m = withOwnerCc({ ...m0, subject: scrubOutbound(m0.subject, m0.to, "email", true), body: scrubOutbound(m0.body, m0.to, "email") });
  recordUsage({ type: "email_sent", qty: 1, ...(m0.gate?.quoteId ? { ref: m0.gate.quoteId } : {}) });
  const id = `MAIL-${Date.now().toString(36)}`;
  if (configured() && m.thread) { try { await sendInThread(m); audit({ type: "email_sent", via: "m365-thread", id, to: m.to, kind: m.kind, ref: m.ref, subject: m.thread.subject ?? m.subject }); return id; } catch (e) { audit({ type: "thread_reply_failed", ref: m.ref, error: String(e).slice(0, 160) }); } } // the client's message is gone: a new email instead
  if (configured()) {
    const res = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(m.from ?? process.env.MAIL_SENDER!)}/sendMail`, {
      method: "POST",
      headers: { authorization: `Bearer ${await graphToken()}`, "content-type": "application/json" },
      body: JSON.stringify({ message: { subject: m.subject, body: m.html ? { contentType: "HTML", content: m.body } : BOLD.test(m.body) ? { contentType: "HTML", content: textToHtml(m.body) } : { contentType: "Text", content: m.body }, toRecipients: [{ emailAddress: { address: m.to } }], ...(m.replyTo ? { replyTo: [{ emailAddress: { address: m.replyTo } }] } : {}), ...(m.attachments?.length ? { attachments: m.attachments.map((a) => ({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.name, contentType: a.contentType, contentBytes: a.bytes.toString("base64") })) } : {}), ...(m.cc?.length ? { ccRecipients: m.cc.map((a) => ({ emailAddress: { address: a } })) } : {}), ...(m.bcc?.length ? { bccRecipients: m.bcc.map((a) => ({ emailAddress: { address: a } })) } : {}) }, saveToSentItems: true }),
    });
    if (res.status !== 202) throw new Error(`Microsoft Graph sendMail failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    audit({ type: "email_sent", via: "m365", id, to: m.to, kind: m.kind, ref: m.ref, subject: m.subject });
    return id;
  }
  mkdirSync(DATA_DIR(), { recursive: true });
  appendFileSync(`${DATA_DIR()}/outbox.jsonl`, JSON.stringify({ id, ts: new Date().toISOString(), ...m, ...(m.thread ? { subject: `Re: ${(m.thread.subject ?? m.subject).replace(/^\s*re:\s*/i, "")}`, inReplyTo: m.thread.messageId } : {}), thread: undefined, gate: undefined, attachments: m.attachments?.map((a) => ({ name: a.name, bytes: a.bytes.length })) }) + "\n");
  audit({ type: "email_sent", via: "outbox-stub", id, to: m.to, kind: m.kind, ref: m.ref, subject: m.subject });
  return id;
}

/**
 * A reply in the client's own thread (Microsoft Graph createReply: the In-Reply-To and References headers and the "RE:" subject are set by Microsoft, so Gmail and
 * Outlook keep it in the same conversation). Only to the address code chose (never reply-all), with the owner's hidden copy and any attachment, then sent.
 */
async function sendInThread(m: Mail): Promise<void> {
  const t = m.thread!, box = encodeURIComponent(t.mailbox), h = { authorization: `Bearer ${await graphToken()}`, "content-type": "application/json" }, G = "https://graph.microsoft.com/v1.0";
  const cr = await fetch(`${G}/users/${box}/messages/${encodeURIComponent(t.messageId)}/createReply`, { method: "POST", headers: h, body: "{}" });
  if (!cr.ok) throw new Error(`createReply ${cr.status}: ${(await cr.text()).slice(0, 200)}`);
  const draft = ((await cr.json()) as { id: string }).id, at = `${G}/users/${box}/messages/${encodeURIComponent(draft)}`;
  const html = m.html ? m.body : textToHtml(m.body);
  const up = await fetch(at, { method: "PATCH", headers: h, body: JSON.stringify({ body: { contentType: "HTML", content: html }, toRecipients: [{ emailAddress: { address: m.to } }], ccRecipients: (m.cc ?? []).map((a) => ({ emailAddress: { address: a } })), bccRecipients: (m.bcc ?? []).map((a) => ({ emailAddress: { address: a } })) }) });
  if (!up.ok) { await fetch(at, { method: "DELETE", headers: h }).catch(() => undefined); throw new Error(`reply draft ${up.status}: ${(await up.text()).slice(0, 200)}`); }
  for (const a of m.attachments ?? []) { const r = await fetch(`${at}/attachments`, { method: "POST", headers: h, body: JSON.stringify({ "@odata.type": "#microsoft.graph.fileAttachment", name: a.name, contentType: a.contentType, contentBytes: a.bytes.toString("base64") }) }); if (!r.ok) { await fetch(at, { method: "DELETE", headers: h }).catch(() => undefined); throw new Error(`attachment ${r.status}`); } }
  const sd = await fetch(`${at}/send`, { method: "POST", headers: h }); if (sd.status !== 202) throw new Error(`send ${sd.status}: ${(await sd.text()).slice(0, 200)}`);
}
