import { isHeld } from "./outgate.js";
import { audit } from "./audit.js";
import { sendMail } from "./mail.js";
import { mailboxOf } from "./mailboxes.js";
import { isSuppressed } from "./outreach.js";
import { loadJson, saveJson } from "./persist.js";
import { relayMsg, markRelaySent } from "./instinctRelay.js";
import { tellOwner } from "./ownerNotify.js";
import * as Q from "./quoting.js";

/** Sends a message the server queued for a client (the quotation with its PDF, a request for details, a logistics update), from rfq@mbapenergy.com, once. */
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
  markRelaySent(id, mailId, now); audit({ type: "instinct_send", id, to, kind: m.kind, quote: m.quoteId });
  return { status: 200, body: { id, sent: true, from: senderMailbox(), to } };
}
