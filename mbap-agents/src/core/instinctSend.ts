import { isHeld } from "./outgate.js";
import { audit } from "./audit.js";
import { sendMail } from "./mail.js";
import { mailboxOf } from "./mailboxes.js";
import { isSuppressed } from "./outreach.js";
import { loadJson, saveJson } from "./persist.js";
import { relayMsg, markRelaySent, inboundById } from "./instinctRelay.js";
import { noteApiEvent } from "./instinctGuard.js";
import { tellOwner } from "./ownerNotify.js";
import * as Q from "./quoting.js";

/**
 * Instinct cannot send as rfq@ from its own Outlook connection, so m.b.a.p. sends for it, from rfq@mbapenergy.com through Microsoft 365
 * (signed with the mbapenergy.com DKIM key, the owner copied as on every client email):
 *  - POST /api/v1/messages/{id}/send   sends a message m.b.a.p. queued for the client, word for word, once. Instinct cannot change its text or recipient.
 *  - POST /api/v1/events {type:"client_message"}   a short free-text note to the client of a quote (or of an inbound message). Code refuses any
 *    figure that looks like a price or amount and any bank or payment detail: prices and payment terms only ever travel in m.b.a.p.'s own quotation.
 */
export const senderMailbox = () => (process.env.QUOTE_MAILBOX ?? mailboxOf("sdr-ae") ?? process.env.MAIL_SENDER ?? "").trim();
type R = { status: number; body: unknown };

export async function sendQueued(id: string, now = new Date()): Promise<R> {
  const m = relayMsg(id); if (!m) return { status: 404, body: { error: "unknown message id" } };
  if (m.sent) return { status: 200, body: { id, sent: true, duplicate: true, at: m.sent.at } };
  const to = m.to.email; if (!to) return { status: 400, body: { error: "this client has no email address: m.b.a.p. only sends email" } };
  if (isSuppressed(to)) return { status: 400, body: { error: "the client unsubscribed: do not contact" } };
  const q = m.quoteId ? Q.getQuote(m.quoteId) : undefined;
  let pdf: { name: string; contentType: string; bytes: Buffer }[] | undefined;
  if (m.kind === "quote" && q) { try { pdf = [{ name: `Quotation-${q.id}.pdf`, contentType: "application/pdf", bytes: await Q.quotePdfFor(q, now) }]; } catch (e) { audit({ type: "instinct_send_pdf_failed", id, error: String(e).slice(0, 100) }); } }
  let mailId: string; try { mailId = await sendMail({ to, subject: m.subject, body: m.body, kind: "care", ref: m.quoteId ?? m.jobId ?? id, from: senderMailbox() || undefined, attachments: pdf, gate: { audience: "client", quoteId: m.quoteId } }); } catch (e) { if (isHeld(e)) return { status: 409, body: { error: `not sent: ${(e as Error).message}` } }; audit({ type: "instinct_send_failed", id, error: String(e).slice(0, 150) }); return { status: 502, body: { error: "the email could not be sent; try again later" } }; }
  markRelaySent(id, mailId, now); audit({ type: "instinct_send", id, to, kind: m.kind, quote: m.quoteId }); noteApiEvent(`sent ${id} (${m.kind}) from ${senderMailbox()} to ${to}: ${m.subject}`, now);
  return { status: 200, body: { id, sent: true, from: senderMailbox(), to } };
}

const BANK = /\b(iban|swift|bic|sort[\s-]?code|routing|beneficiary|account\s*(no|number|#|details)|bank\s*(details|account|transfer|wire)|wire\s*transfer|remit|payment\s*(details|instructions))\b/i;
const MONEY = /(\b(usd|us\$|eur|aed|gbp|kes|zar)\s*\d)|(\$\s*\d)|(\d[\d,.]*\s*(usd|us\$|eur|aed|dollars?|\/\s*l\b|per\s*(litre|liter|l|gallon|usg)\b|cents?))/i;
const LINK = /(\b[a-z][a-z0-9+.-]*:\/\/)|\bwww\.|\b[\w.-]+\.(com|net|org|io|ae|co|info|biz)\b/i;
/** 7 or more digits in a row (spaces, dots, dashes, brackets and + allowed between them): a phone or account number. Dates and times are not counted. */
const PHONE = (t: string) => (t.replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?Z?)?\b/g, " ").replace(/\b\d{1,2}:\d{2}\b/g, " ").match(/\+?\d(?:[\s().-]*\d){6,}/g) ?? []).length > 0;
export function clientTextProblem(t: string): string | null {
  if (BANK.test(t)) return "it mentions bank or payment details: those only ever travel in m.b.a.p.'s own quotation and are confirmed by phone";
  if (MONEY.test(t)) return "it contains a price or an amount: prices only travel in m.b.a.p.'s quotation (use the reply event with askUsdPerL for a client's price request)";
  if (LINK.test(t) || /@/.test(t)) return "it contains a link, a web or email address: clients only ever deal with rfq@mbapenergy.com";
  if (PHONE(t)) return "it contains a phone or account number: clients only ever use the numbers printed on m.b.a.p.'s quotation";
  return null;
}
const DAY_CAP = 10, TOTAL_CAP = 30;
export async function clientMessage(b: any, now = new Date()): Promise<R> {
  const text = typeof b?.text === "string" ? b.text.trim() : ""; if (!text || text.length > 2000) return { status: 400, body: { error: "text is required, at most 2000 characters" } };
  const q = typeof b?.quoteId === "string" ? Q.getQuote(b.quoteId.trim().toUpperCase()) : undefined, inb = typeof b?.inboundId === "string" ? inboundById(b.inboundId.trim()) : undefined;
  const to = (q?.contact.email ?? (inb?.channel === "email" || inb?.channel === "web" ? inb.from : undefined))?.toLowerCase();
  if (!q && !inb) return { status: 400, body: { error: "quoteId or inboundId is required: a note only goes to a client who wrote to us" } };
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) return { status: 400, body: { error: "this client has no email address" } };
  if (isSuppressed(to)) return { status: 400, body: { error: "the client unsubscribed: do not contact" } };
  const why = clientTextProblem(text); if (why) { audit({ type: "instinct_note_refused", to, why: why.slice(0, 40) }); noteApiEvent(`note to ${to} REFUSED: ${why.split(":")[0]}`, now); return { status: 400, body: { error: `not sent: ${why}` } }; }
  const today = now.toISOString().slice(0, 10), key = `${today}:${to}`, c = loadJson<Record<string, number>>("instinct-notes", {}); if ((c[key] ?? 0) >= DAY_CAP) return { status: 429, body: { error: `at most ${DAY_CAP} notes per client per day` } };
  if ((c[`${today}:*`] ?? 0) >= TOTAL_CAP) { if (!c[`${today}:alerted`]) { c[`${today}:alerted`] = 1; saveJson("instinct-notes", c); audit({ type: "instinct_note_cap_reached", day: today }); await tellOwner("ALERT: Instinct reached the daily limit of client notes", `Instinct has sent ${TOTAL_CAP} notes to clients today, the daily limit. Further notes are refused until tomorrow (UTC). Quotations from /messages still go out.\n\nIf you did not expect this many, check today's notes in your mailbox (you get a hidden copy of each). If they look wrong, the Instinct key may have leaked: change it.`, `instinct-cap:${today}`).catch(() => undefined); } return { status: 429, body: { error: `at most ${TOTAL_CAP} notes per day in total` } }; }
  const ref = q?.id ?? inb!.id, subject = q ? `Re: your fuel request (${q.id})` : `Re: ${inb!.subject?.replace(/^re:\s*/i, "").slice(0, 100) || "your message"}`;
  const body = `${text}\n\n${Q.cfg().template.closing ?? ""}\n\n${Q.BANK_NOTICE}`.replace(/\n{3,}/g, "\n\n").trim();
  let mailId: string; try { mailId = await sendMail({ to, subject, body, kind: "care", ref, from: senderMailbox() || undefined, gate: { audience: "client", quoteId: ref } }); } catch (e) { if (isHeld(e)) return { status: 409, body: { error: `not sent: ${(e as Error).message}` } }; audit({ type: "instinct_send_failed", ref, error: String(e).slice(0, 150) }); return { status: 502, body: { error: "the email could not be sent; try again later" } }; }
  for (const k of Object.keys(c)) if (!k.startsWith(now.toISOString().slice(0, 10))) delete c[k]; c[key] = (c[key] ?? 0) + 1; c[`${today}:*`] = (c[`${today}:*`] ?? 0) + 1; saveJson("instinct-notes", c);
  audit({ type: "instinct_note_sent", to, ref, chars: text.length }); noteApiEvent(`note from ${senderMailbox()} to ${to} about ${ref} (${text.length} characters)`, now);
  return { status: 200, body: { sent: true, from: senderMailbox(), to, mailId } };
}
