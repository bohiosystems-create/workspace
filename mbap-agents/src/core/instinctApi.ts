import { withCostRef, contactRef } from "./usage.js";
import { litresFromUsg } from "./money.js";
import { audit } from "./audit.js";
import { sendMail } from "./mail.js";
import { scrubOutbound } from "./supplierSecrecy.js";
import { ownerMailbox } from "./outreach.js";
import * as Q from "./quoting.js";
import * as L from "./logistics.js";
import { messagesSince, inboundSince, refFor, setRef, relayToClient } from "./instinctRelay.js";
import { extractRequest, compareWithRequest, airportFromText, scanQuantities, resolveDate, scanAircraft, scanRegistration } from "./extract.js";
import { holdAccept, pendingAccept, noteApiEvent } from "./instinctGuard.js";
import { clientMessage } from "./instinctSend.js";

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
  return { id: q.id, updated: q.updated, status: job ? "confirmed" : pendingAccept(q.id) ? "awaiting_owner" : STATUS[q.status], contact: { name: q.contact.name, company: q.contact.company, email: q.contact.email, phone: q.contact.phone }, airport: q.airport, airportName: q.airportName, litres: q.litres, product: q.product, upliftDate: q.upliftDate, aircraft: q.aircraft,
    missing: q.missing, ...(r ? { priceUsdPerL: q.priceUsdPerL, totalUsd: q.totalUsd, validUntil: q.validUntil, message: { subject: scrubOutbound(r.subject, q.contact.email ?? q.contact.phone ?? "client", "api view", true), body: scrubOutbound(r.body, q.contact.email ?? q.contact.phone ?? "client", "api view", true) } } : {}), ...(job ? { jobId: job.id, jobStatus: job.status } : {}) };
};
export const quotesSince = (since?: string, now = new Date()) => { const l = Q.listQuotes(undefined, now).filter((q) => !since || q.updated > since).sort((a, b) => a.updated.localeCompare(b.updated)).slice(0, 200); return { quotes: l.map((q) => view(q, now)), cursor: l.at(-1)?.updated ?? since ?? null }; };
export const inboundApi = (since?: string) => { const m = inboundSince(since); return { inbound: m, cursor: m.at(-1)?.ts ?? since ?? null }; };
export const messagesApi = (since?: string) => { const m = messagesSince(since); return { messages: m, cursor: m.at(-1)?.ts ?? since ?? null }; };

type R = { status: number; body: unknown };
const bad = (error: string): R => ({ status: 400, body: { error } }), str = (v: unknown, n = 200) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : undefined);
/** Fields Instinct left out, read from the client's own words: only when the text gives exactly one clear answer. */
export function fillFromText(text: string | undefined, f: { airport?: string; litres?: number; upliftDate?: string; aircraft?: string; registration?: string }, now = new Date()): { airport?: string; litres?: number; upliftDate?: string; aircraft?: string; registration?: string; airportQuestion?: string } {
  if (!text) return f; const out = { ...f };
  { const a = airportFromText(text, out.airport); // the client's words decide: Instinct's pick is kept only when the words do not leave it open
    if (a.question) { out.airport = undefined; (out as any).airportQuestion = a.question; } else if (!out.airport && a.icao) out.airport = a.icao; }
  if (!out.aircraft) out.aircraft = scanAircraft(text);
  if (!out.registration) out.registration = scanRegistration(text);
  if (out.litres === undefined) { const l = [...new Set(scanQuantities(text).filter((x) => x.litres && x.trust === "proven").map((x) => x.litres!))]; if (l.length === 1) out.litres = l[0]; }
  if (!out.upliftDate) { const d = [...new Set(text.split(/\n/).map((x) => /^\s*(?:uplift\s*)?date\s*[:\-]\s*(.+)$/i.exec(x)?.[1]).filter(Boolean).map((x) => resolveDate(x!, now)).filter((r) => r?.iso && r.trust === "proven").map((r) => r!.iso!))]; if (d.length === 1) out.upliftDate = d[0]; }
  if (!out.upliftDate) { const M = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"; const re = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${M})\\b(?:\\s+(\\d{4}))?|\\b(${M})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "gi");
    const d = [...new Set([...text.matchAll(re)].map((m) => resolveDate(m[1] ? `${m[1]} ${m[2]}${m[3] ? " " + m[3] : ""}` : `${m[5]} ${m[4]}${m[6] ? " " + m[6] : ""}`, now)).filter((r) => r?.iso).map((r) => r!.iso!))]; if (d.length === 1) out.upliftDate = d[0]; } // "21 December", "the 21st of Dec", "December 21": one date only
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}
/** The client's own words, under whichever name Instinct used for them. */
const TEXT_KEYS = ["requestText", "text", "note", "notes", "message", "body", "emailBody", "email", "description", "details", "request", "summary", "content", "originalText", "clientText"];
export const requestTextOf = (b: any): string | undefined => { const parts = TEXT_KEYS.map((k) => b?.[k]).concat([b?.contact?.note, b?.contact?.message]).filter((v) => typeof v === "string" && v.trim()) as string[]; return parts.length ? str([...new Set(parts)].join("\n"), 1500) : undefined; };
const qty = (b: any): number | undefined | "bad" => { const l = b.litres, g = b.usGallons; if (l === undefined && g === undefined) return undefined; const v = l !== undefined ? Number(l) : litresFromUsg(Number(g)); return Number.isFinite(v) && v > 0 ? Math.round(v) : "bad"; };
const origin = (q: Q.Quote): Q.Origin => ({ channel: "instinct", email: q.contact.email, phone: q.contact.phone });

/**
 * Read the client's own words (AI readers with no tools, numbers worked out by code) and compare them with the fields Instinct sent.
 * A disagreement or anything ambiguous becomes a question to the client through Instinct, and the quote cannot go out on its own.
 */
export async function checkClientWords(id: string, text: string, now = new Date()): Promise<void> {
  const q = Q.getQuote(id); if (!q) return; const same = (p: Q.Quote) => (q.contact.email && p.contact.email === q.contact.email) || (q.contact.phone && p.contact.phone === q.contact.phone);
  const pastOrders = Q.listQuotes(undefined, now).filter((p) => p.id !== id && p.sent && same(p)).map((p) => ({ id: p.id, created: p.created, airport: p.airport, litres: p.litres }));
  try {
    const x = await extractRequest(text, { now, pastOrders }), c = compareWithRequest({ litres: q.litres, airport: q.airport, upliftDate: q.upliftDate, asked: q.asked }, x, now);
    Q.attachExtraction(id, x, c.questions, c.warnings); const ask = [...c.questions, ...x.questions], q1 = Q.getQuote(id)!;
    if (ask.length && q1.status === "pending_owner") await relayToClient({ kind: "info", quoteId: id, to: { name: q.contact.name, company: q.contact.company, email: q.contact.email, phone: q.contact.phone }, subject: `Your fuel request (${id}): please confirm`, body: `Thank you for your request. Before we quote, please confirm:\n${ask.map((a) => `- ${a}`).join("\n")}` }, now);
  } catch (e) { audit({ type: "extraction_failed", id, error: String((e as Error).message ?? e).slice(0, 120) }); }
}

/** Every cost an Instinct event causes is tagged with its quote (or, for a new request, the client) so tellus can show the cost per request. */
export function handleEvent(b: any, now = new Date()): Promise<R> {
  const ref = typeof b?.quoteId === "string" && /^Q-\d{4,}$/.test(b.quoteId) ? b.quoteId : contactRef({ email: typeof b?.contact?.email === "string" ? b.contact.email : undefined, phone: typeof b?.contact?.phone === "string" ? b.contact.phone : undefined });
  return withCostRef(ref, () => handleEventInner(b, now));
}
async function handleEventInner(b: any, now: Date): Promise<R> {
  const type = str(b?.type, 30);
  if (type === "request_quote") {
    const ref = str(b.externalRef, 80); if (ref) { const q0 = refFor(ref) && Q.getQuote(refFor(ref)!); if (q0) { noteApiEvent(`request_quote ${ref} repeated: same ${q0.id}, no new quote`, now); return { status: 200, body: { quoteId: q0.id, status: view(q0, now).status, duplicate: true } }; } }
    const email = str(b.contact?.email, 120)?.toLowerCase(), phone = str(b.contact?.phone, 30)?.replace(/[^\d]/g, ""), n = qty(b); if (n === "bad") return bad("litres or usGallons must be a positive number");
    if (!email && !phone) return bad("contact.email or contact.phone is required: it is where the answer goes"); if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return bad("contact.email is not an email address");
    const text = requestTextOf(b), ff = fillFromText(text, { airport: str(b.airport, 40), litres: n, upliftDate: str(b.upliftDate, 40), aircraft: str(b.aircraft, 60), registration: str(b.registration, 12) }, now), r = Q.draftQuote({ airport: ff.airport, airportQuestion: ff.airportQuestion, litres: ff.litres, product: str(b.product, 40), upliftDate: ff.upliftDate, aircraft: ff.aircraft, registration: ff.registration, company: str(b.contact?.company, 100), contactName: str(b.contact?.name, 80), requestSummary: text?.slice(0, 400), requestedPriceUsdPerL: Number(b.requestedPriceUsdPerL) > 0 ? Number(b.requestedPriceUsdPerL) : undefined }, { channel: "instinct", email, phone }, now);
    if (!r.ok) return bad(r.error); if (ref) setRef(ref, r.quote.id);
    if (!r.quote.airport || !r.quote.litres) audit({ type: "instinct_request_incomplete", id: r.quote.id, keys: Object.keys(b ?? {}).slice(0, 30), textChars: text?.length ?? 0 }); // which fields arrived (names only, never content) // saved at once, so a retry while the readers work finds this quote
    const how = await withCostRef(r.quote.id, async () => { if (text) { Q.attachRequest(r.quote.id, text, now); await checkClientWords(r.quote.id, text, now); } return Q.notifyAfter(r.quote, now); }); const q = Q.getQuote(r.quote.id)!; noteApiEvent(`request_quote -> ${q.id}: ${q.airport ?? "?"}, ${q.litres?.toLocaleString("en-US") ?? "?"} L, for ${q.contact.email ?? q.contact.phone} (${view(q, now).status})`, now); return { status: 200, body: { quoteId: q.id, status: view(q, now).status, missing: q.missing, note: how } };
  }
  if (type === "client_message") return clientMessage(b, now);
  const q0 = Q.getQuote(str(b?.quoteId, 20) ?? ""); if (!type || !["reply", "accept", "new_quote"].includes(type)) return bad("type must be request_quote, reply, accept, new_quote or client_message"); if (!q0) return bad("unknown quoteId");
  if (type === "reply") {
    const ask = b.askUsdPerL !== undefined ? Number(b.askUsdPerL) : undefined, text = str(b.text, 1500);
    if (ask !== undefined) { const r = Q.negotiate(q0.id, ask, origin(q0), now); if (!r.ok) return bad(r.error); const q = Q.getQuote(r.quoteId)!; await Q.notifyAfter(q, now); noteApiEvent(`reply on ${q0.id}: client asks USD ${ask}/L -> ${r.decision} (${q.id})`, now); return { status: 200, body: { quoteId: q.id, decision: r.decision, message: r.message, status: view(q, now).status } }; }
    if (!text) return bad("text or askUsdPerL is required");
    audit({ type: "instinct_client_reply", quote: q0.id, chars: text.length }); const to = ownerMailbox(); if (to) { try { await sendMail({ to, subject: `Client replied on ${q0.id}`, body: `${q0.contact.company ?? q0.contact.name ?? q0.contact.email ?? q0.contact.phone} replied about ${q0.id} (${q0.airport ?? "?"}):\n\n${text}`, kind: "report", ref: q0.id, gate: { audience: "owner" } }); } catch { /* the reply is still recorded in the audit log */ } }
    noteApiEvent(`reply on ${q0.id}: ${text.length} characters, passed to you by email`, now); return { status: 200, body: { quoteId: q0.id, recorded: true } };
  }
  if (type === "accept") {
    const d0 = { ...b, ...(typeof b.details === "object" && b.details ? b.details : {}) }, pick = (...k: string[]) => k.map((x) => d0[x]).find((v) => v !== undefined && v !== null && v !== ""); // flight details nested under "details" or sent flat, under the usual names
    const d = { aircraftType: pick("aircraftType", "aircraft", "aircraftModel", "type"), registration: pick("registration", "reg", "tail", "tailNumber"), eta: pick("eta", "arrival", "arrivalTime"), etd: pick("etd", "departure", "departureTime"), itinerary: pick("itinerary", "route"), litres: pick("litres", "liters", "quantity", "quantityLitres"), usGallons: pick("usGallons", "gallons"), operatorName: pick("operatorName", "operator", "company"), crewName: pick("crewName", "crew"), crewPhone: pick("crewPhone"), crewEmail: pick("crewEmail") } as Record<string, any>, n = qty({ litres: d.litres, usGallons: d.usGallons }); if (n === "bad") return bad("details.litres or details.usGallons must be a positive number");
    const h = await holdAccept(q0.id, { aircraftType: str(d.aircraftType, 60), registration: str(d.registration, 12), eta: str(d.eta, 40), etd: str(d.etd, 40), itinerary: str(d.itinerary, 200), quantity: n, unit: n === undefined ? undefined : "litres", operatorName: str(d.operatorName, 100), crewName: str(d.crewName, 80), crewPhone: str(d.crewPhone, 40), crewEmail: str(d.crewEmail, 120) }, now);
    if (!h.ok) return bad(h.error);
    if (h.held) { noteApiEvent(`accept on ${q0.id}: held for the owner's confirmation`, now); return { status: 202, body: { quoteId: q0.id, status: "awaiting_owner", note: "The acceptance is recorded and waits for the owner's confirmation. Tell the client it is being confirmed; do not confirm the fuel yet." } }; }
    const r = h.job!; if (!r.ok) return bad(r.error); noteApiEvent(`flight details for ${q0.id} (${r.job.id})`, now); return { status: 200, body: { jobId: r.job.id, jobStatus: r.job.status, missing: r.missing, created: r.created } };
  }
  const n = qty(b); if (n === "bad") return bad("litres or usGallons must be a positive number");
  const r = Q.draftQuote({ id: q0.id, airport: str(b.airport, 40), litres: n, upliftDate: str(b.upliftDate, 40), aircraft: str(b.aircraft, 60), requestSummary: str(b.text, 400) }, origin(q0), now); if (!r.ok) return bad(r.error);
  { const t = str(b.text, 1500); if (t) { Q.attachRequest(r.quote.id, t, now); await checkClientWords(r.quote.id, t, now); } }
  const how = await Q.notifyAfter(r.quote, now); const q = Q.getQuote(r.quote.id)!; noteApiEvent(`new_quote for ${q0.id} -> ${q.id}: ${q.airport ?? "?"}, ${q.litres?.toLocaleString("en-US") ?? "?"} L`, now); return { status: 200, body: { quoteId: q.id, status: view(q, now).status, replaces: q0.id, note: how } };
}
