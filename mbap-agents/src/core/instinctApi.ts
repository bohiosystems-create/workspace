import { audit } from "./audit.js";
import { sendMail } from "./mail.js";
import { ownerMailbox } from "./outreach.js";
import * as Q from "./quoting.js";
import * as L from "./logistics.js";
import { messagesSince, inboundSince, refFor, setRef } from "./instinctRelay.js";

/**
 * The API Instinct uses when it is the sales agent: plain HTTPS and JSON, one bearer key, polling.
 *   GET  /api/v1/quotes?since=ISO     new or changed quotations, each with a status
 *   GET  /api/v1/inbound?since=ISO    what clients wrote to us on email, WhatsApp, SMS and the web form (after the instant acknowledgement), for Instinct to read and answer
 *   GET  /api/v1/messages?since=ISO   what Instinct must pass on to a client (the approved quotation, requests for missing details, logistics updates)
 *   POST /api/v1/events               the client's request, reply, acceptance or request for a new quotation
 * MBAP's code prices every quotation and the owner approves it; nothing here shows cost, margin or the floor, approves, releases logistics or changes a price.
 */
const G = 3.785411784, STATUS: Record<Q.QStatus, string> = { needs_info: "needs_info", pending_owner: "preparing", sent: "sent", declined: "declined", expired: "expired" };
export const view = (q: Q.Quote, now = new Date()) => {
  const job = L.listJobs().find((j) => j.quoteId === q.id && j.status !== "cancelled"), r = q.status === "sent" || q.status === "expired" ? Q.renderQuote(q, now) : undefined;
  return { id: q.id, updated: q.updated, status: job ? "confirmed" : STATUS[q.status], contact: { name: q.contact.name, company: q.contact.company, email: q.contact.email, phone: q.contact.phone }, airport: q.airport, airportName: q.airportName, litres: q.litres, product: q.product, upliftDate: q.upliftDate, aircraft: q.aircraft,
    missing: q.missing, ...(r ? { priceUsdPerL: q.priceUsdPerL, totalUsd: q.totalUsd, validUntil: q.validUntil, message: { subject: r.subject, body: r.body } } : {}), ...(job ? { jobId: job.id, jobStatus: job.status } : {}) };
};
export const quotesSince = (since?: string, now = new Date()) => { const l = Q.listQuotes(undefined, now).filter((q) => !since || q.updated > since).sort((a, b) => a.updated.localeCompare(b.updated)).slice(0, 200); return { quotes: l.map((q) => view(q, now)), cursor: l.at(-1)?.updated ?? since ?? null }; };
export const inboundApi = (since?: string) => { const m = inboundSince(since); return { inbound: m, cursor: m.at(-1)?.ts ?? since ?? null }; };
export const messagesApi = (since?: string) => { const m = messagesSince(since); return { messages: m, cursor: m.at(-1)?.ts ?? since ?? null }; };

type R = { status: number; body: unknown };
const bad = (error: string): R => ({ status: 400, body: { error } }), str = (v: unknown, n = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined);
const qty = (b: any): number | undefined | "bad" => { const l = b.litres, g = b.usGallons; if (l === undefined && g === undefined) return undefined; const v = l !== undefined ? Number(l) : Number(g) * G; return Number.isFinite(v) && v > 0 ? Math.round(v) : "bad"; };
const origin = (q: Q.Quote): Q.Origin => ({ channel: "instinct", email: q.contact.email, phone: q.contact.phone });

export async function handleEvent(b: any, now = new Date()): Promise<R> {
  const type = str(b?.type, 30);
  if (type === "request_quote") {
    const ref = str(b.externalRef, 80); if (ref) { const q0 = refFor(ref) && Q.getQuote(refFor(ref)!); if (q0) return { status: 200, body: { quoteId: q0.id, status: view(q0, now).status, duplicate: true } }; }
    const email = str(b.contact?.email, 120)?.toLowerCase(), phone = str(b.contact?.phone, 30)?.replace(/[^\d]/g, ""), n = qty(b); if (n === "bad") return bad("litres or usGallons must be a positive number");
    if (!email && !phone) return bad("contact.email or contact.phone is required: it is where the answer goes"); if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad("contact.email is not an email address");
    const text = str(b.requestText, 1500), r = Q.draftQuote({ airport: str(b.airport, 40), litres: n, product: str(b.product, 40), upliftDate: str(b.upliftDate, 40), aircraft: str(b.aircraft, 60), company: str(b.contact?.company, 100), contactName: str(b.contact?.name, 80), requestSummary: text?.slice(0, 400), requestedPriceUsdPerL: Number(b.requestedPriceUsdPerL) > 0 ? Number(b.requestedPriceUsdPerL) : undefined }, { channel: "instinct", email, phone }, now);
    if (!r.ok) return bad(r.error); if (text) Q.attachRequest(r.quote.id, text, now); if (ref) setRef(ref, r.quote.id);
    const how = await Q.notifyAfter(r.quote, now); const q = Q.getQuote(r.quote.id)!; return { status: 200, body: { quoteId: q.id, status: view(q, now).status, missing: q.missing, note: how } };
  }
  const q0 = Q.getQuote(str(b?.quoteId, 20) ?? ""); if (!type || !["reply", "accept", "new_quote"].includes(type)) return bad("type must be request_quote, reply, accept or new_quote"); if (!q0) return bad("unknown quoteId");
  if (type === "reply") {
    const ask = b.askUsdPerL !== undefined ? Number(b.askUsdPerL) : undefined, text = str(b.text, 1500);
    if (ask !== undefined) { const r = Q.negotiate(q0.id, ask, origin(q0), now); if (!r.ok) return bad(r.error); const q = Q.getQuote(r.quoteId)!; await Q.notifyAfter(q, now); return { status: 200, body: { quoteId: q.id, decision: r.decision, message: r.message, status: view(q, now).status } }; }
    if (!text) return bad("text or askUsdPerL is required");
    audit({ type: "instinct_client_reply", quote: q0.id, chars: text.length }); const to = ownerMailbox(); if (to) { try { await sendMail({ to, subject: `Client replied on ${q0.id}`, body: `${q0.contact.company ?? q0.contact.name ?? q0.contact.email ?? q0.contact.phone} replied about ${q0.id} (${q0.airport ?? "?"}):\n\n${text}`, kind: "report", ref: q0.id }); } catch { /* the reply is still recorded in the audit log */ } }
    return { status: 200, body: { quoteId: q0.id, recorded: true } };
  }
  if (type === "accept") {
    const d = b.details ?? {}, n = qty({ litres: d.litres, usGallons: d.usGallons }); if (n === "bad") return bad("details.litres or details.usGallons must be a positive number");
    const r = await L.confirmSale({ quoteId: q0.id, aircraftType: str(d.aircraftType, 60), registration: str(d.registration, 12), eta: str(d.eta, 40), etd: str(d.etd, 40), itinerary: str(d.itinerary, 200), quantity: n, unit: "litres", operatorName: str(d.operatorName, 100), crewName: str(d.crewName, 80), crewPhone: str(d.crewPhone, 40), crewEmail: str(d.crewEmail, 120) }, "panel", now);
    if (!r.ok) return bad(r.error); return { status: 200, body: { jobId: r.job.id, jobStatus: r.job.status, missing: r.missing, created: r.created } };
  }
  const n = qty(b); if (n === "bad") return bad("litres or usGallons must be a positive number");
  const r = Q.draftQuote({ id: q0.id, airport: str(b.airport, 40), litres: n, upliftDate: str(b.upliftDate, 40), aircraft: str(b.aircraft, 60), requestSummary: str(b.text, 400) }, origin(q0), now); if (!r.ok) return bad(r.error);
  const how = await Q.notifyAfter(r.quote, now); const q = Q.getQuote(r.quote.id)!; return { status: 200, body: { quoteId: q.id, status: view(q, now).status, replaces: q0.id, note: how } };
}
