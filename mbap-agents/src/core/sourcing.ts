import { utcDay } from "./clock.js";
import { agents } from "../agents/index.js";
import { runAgent } from "./agent.js";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { sendMail } from "./mail.js";
import { mailboxOf } from "./mailboxes.js";
import { tellOwner } from "./ownerNotify.js";
import { isOwnerNumber } from "./lines.js";
import { chasesPaused } from "./pause.js";
import { getSettings, saveSettings } from "./settings.js";
import { getAirport } from "../data/airports.js";
import { getSupplier, saveSupplier, setSupplierStatus, recordQuote } from "./procurement.js";
import { cfg, closeQuote, draftQuote, getQuote, isJetA1, notifyAfter, registerSourcing, type Quote } from "./quoting.js";
import { priceFor, computeDailyPrices } from "./dailyPrice.js";
import { FAST_MODEL } from "./models.js";
import { blockSupplierMail, supplierMailBlocked } from "./supplierGuard.js";
import { lookalikeOf } from "./fraudGuard.js";
import type { AgentDef, Session } from "./types.js";

/**
 * A quotation for an airport where we have no supplier account and no current price. Code runs the process, the agent only searches and reads:
 *  1. the agent searches the web for the airport's fuel suppliers and finds contacts (FullEnrich),
 *  2. an enquiry goes to each (templated by code: uplift date, price, payment terms, supply terms; the client is never named; at most 5 per case, more only with the owner's approval),
 *  3. each supplier's FULL reply and a summary go to the owner, who approves the supplier and the price (nothing is bought or quoted before that),
 *  4. after approval the supplier is cleared, its price enters the sheet (the lowest of all cleared suppliers is used) and the quotation is drafted again: the normal approval follows,
 *  5. the client hears "still working on it" after an hour; if the owner does not answer for 6 hours the client is told we cannot help this time.
 */
export const MAX_OUTREACH = 5, QUIET_HOURS = 24, MAX_TEST_OUTREACH = 20;
/** real enquiries count toward the limit; "would have been sent" test ones do not (they have their own, higher cap) */
const realSent = (c: Case) => c.outreaches.filter((o) => !o.testOnly).length;
export interface Outreach { id: string; name: string; email: string; supplierId?: string; sentAt: string; /** test quote or before launch: recorded, NOT sent */ testOnly?: boolean; foundBy?: "instinct" | "owner" | "agent"; sourceUrl?: string; reply?: { at: string; text: string; summary: string; priceUsdPerL?: number; basis: "all_in" | "fuel"; validUntil?: string; paymentTerms?: string; supplyTerms?: string }; approved?: boolean; rejected?: boolean }
export interface Case { id: string; quoteId: string; airport: string; upliftDate?: string; started: string; status: "searching" | "open" | "priced" | "closed"; outreaches: Outreach[]; extraApproved: boolean; extraAskedAt?: string; ownerSince?: string; ownerChases: number; workingNoteSent?: boolean; /** no offer after QUIET_HOURS: the owner was asked to keep looking or close */ quietAskedAt?: string; /** the owner said keep looking: the quiet clock restarts here */ keptAt?: string; closedNote?: string }
interface Store { n: number; cases: Case[] }
const st = () => loadJson<Store>("sourcing", { n: 0, cases: [] }), save = (s: Store) => saveJson("sourcing", s);
export const cases = (open = false) => st().cases.filter((c) => !open || c.status !== "closed"), getCase = (id: string) => st().cases.find((c) => c.id.toUpperCase() === id.toUpperCase());
const day = utcDay; // the one clock (clock.ts)


/** Called when a quote has no price because nobody supplies that airport. One case per airport and uplift date per quote. */
export async function openCase(q: Quote, now = new Date(), run: typeof runAgent = runAgent): Promise<string> {
  if (!q.airport || !isJetA1(q.product) || q.priceUsdPerL !== undefined || priceFor(q.airport, now)) return "not needed";
  const s = st(), have = s.cases.find((c) => c.quoteId === q.id && c.status !== "closed"); if (have) return `case ${have.id} already open`;
  const c: Case = { id: `S-${String(++s.n).padStart(4, "0")}`, quoteId: q.id, airport: q.airport, upliftDate: q.upliftDate, started: now.toISOString(), status: "searching", outreaches: [], extraApproved: false, ownerChases: 0 }; s.cases.push(c); save(s); audit({ type: "sourcing_opened", id: c.id, quote: q.id, airport: q.airport });
  await tellOwner(`No supplier at ${q.airport}: sourcing ${c.id}`, `${q.id} (${q.airportName ?? q.airport}, ${q.litres?.toLocaleString("en-US") ?? "?"} L, uplift ${q.upliftDate ?? "?"}) has no supplier account and no price. Instinct searches for suppliers there and sends their contacts; code writes the enquiry (up to ${MAX_OUTREACH}; for a TEST quote or before launch nothing is sent, you see what would have been sent in tellus, Prices tab). Nothing is quoted or bought before you approve a supplier and its price.`, `sourcing:${c.id}`);
  const s2 = st(), c2 = s2.cases.find((x) => x.id === c.id)!; if (c2.status === "searching") { c2.status = "open"; save(s2); } return `sourcing ${c.id} started: ${c2.outreaches.length} enquiries sent`;
}
registerSourcing((q, now) => openCase(q, now));

const enquiryText = (c: Case) => ({ subject: `Jet A-1 enquiry: ${getAirport(c.airport)?.name ?? c.airport} (${c.airport})${c.upliftDate ? `, uplift ${c.upliftDate}` : ""}`, body: `Good day,\n\nWe are looking to buy Jet A-1 (ASTM D1655 / DEF STAN 91-091) into-plane at ${getAirport(c.airport)?.name ?? c.airport} (${c.airport})${c.upliftDate ? ` for an uplift on ${c.upliftDate}` : ""}. Could you please send us:\n\n- your price per litre in USD, delivered into-plane, and what it includes (taxes, fees, into-plane service);\n- the date until which that price holds;\n- your payment terms;\n- your terms of supply (minimum quantity, notice needed, release documents, any restrictions).\n\nThis is an enquiry only and commits neither side. Thank you.\n\nKind regards,\nm.b.a.p. procurement` });
/** One enquiry. Code enforces the limit and the wording. */
export async function sendEnquiry(caseId: string, to: { name: string; email: string; sourceUrl?: string; foundBy?: Outreach["foundBy"] }, now = new Date()): Promise<string> {
  const s = st(), c = s.cases.find((x) => x.id.toUpperCase() === caseId.toUpperCase()); if (!c || c.status === "closed") return "REFUSED: no open case with that id";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to.email)) return "REFUSED: that is not an email address";
  { const fake = lookalikeOf(to.email); if (fake) return `REFUSED: ${to.email.split("@")[1]} imitates ${fake}`; } if (c.outreaches.some((o) => o.email.toLowerCase() === to.email.toLowerCase())) return "already asked: that address got an enquiry";
  if (c.outreaches.filter((o) => o.testOnly).length >= MAX_TEST_OUTREACH && blockSupplierMail(c.quoteId, "sourcing_enquiry_cap", to.email)) return `REFUSED: ${MAX_TEST_OUTREACH} test enquiries are recorded for this case already`;
  if (realSent(c) >= MAX_OUTREACH && !c.extraApproved && !supplierMailBlocked(c.quoteId)) { if (!c.extraAskedAt) { c.extraAskedAt = now.toISOString(); c.ownerSince ??= now.toISOString(); save(s); await tellOwner(`More outreach needs your approval: ${c.id}`, `${c.id} (${c.airport}): ${MAX_OUTREACH} suppliers have been asked and I found more (${to.name}). Reply "approve more ${c.id}" to allow further enquiries.`, `sourcing:${c.id}:more`); } return `REFUSED: ${MAX_OUTREACH} enquiries are the limit; the owner was asked to approve more`; }
  const testOnly = blockSupplierMail(c.quoteId, "sourcing_enquiry", to.email), t = enquiryText(c); // test quote or before launch: recorded as "would have been sent", nothing leaves
  const sup = testOnly ? { ok: false as const } : saveSupplier({ name: to.name, category: "fuel_supply", country: "unknown", airports: [c.airport], email: to.email, sourceUrl: to.sourceUrl, notes: `found for sourcing ${c.id}` }, "system", now);
  if (!testOnly) await sendMail({ to: to.email, subject: t.subject, body: t.body, kind: "procurement", ref: `${c.id}`, from: mailboxOf("procurement"), gate: { audience: "supplier", quoteId: c.quoteId } });
  const o: Outreach = { id: `${c.id}.${c.outreaches.length + 1}`, name: to.name.slice(0, 80), email: to.email.toLowerCase(), supplierId: sup.ok ? (sup as any).id : undefined, sentAt: now.toISOString(), testOnly: testOnly || undefined, foundBy: to.foundBy, sourceUrl: to.sourceUrl?.slice(0, 300) }; c.outreaches.push(o); c.status = "open"; save(s); audit({ type: testOnly ? "sourcing_enquiry_test_only" : "sourcing_enquiry", id: o.id, to: o.email });
  return testOnly ? `TEST: enquiry ${o.id} to ${o.name} (${o.email}) was recorded but NOT sent (test quote, or before launch). This is what would have gone:\n\nSubject: ${t.subject}\n\n${t.body}` : `Enquiry ${o.id} sent to ${o.name}.`;
}
/** A supplier's answer, recorded as it was stated. The owner gets the full text and a summary and decides. */
export async function logReply(caseId: string, who: { outreachId?: string; email?: string }, r: { fullReply: string; summary: string; priceUsdPerL?: number; basis?: "all_in" | "fuel"; validUntil?: string; paymentTerms?: string; supplyTerms?: string }, now = new Date()): Promise<string> {
  const s = st(), c = s.cases.find((x) => x.id.toUpperCase() === caseId.toUpperCase()); if (!c) return "REFUSED: unknown case";
  const o = c.outreaches.find((x) => (who.outreachId && x.id === who.outreachId) || (who.email && x.email === who.email.toLowerCase())); if (!o) return "REFUSED: no enquiry was sent to that supplier";
  if (r.priceUsdPerL !== undefined && !(r.priceUsdPerL > 0.2 && r.priceUsdPerL < 10)) return "REFUSED: the price is not plausible in USD per litre: convert it first";
  o.reply = { at: now.toISOString(), text: r.fullReply.slice(0, 4000), summary: r.summary.slice(0, 600), priceUsdPerL: r.priceUsdPerL, basis: r.basis ?? "all_in", validUntil: r.validUntil, paymentTerms: r.paymentTerms?.slice(0, 200), supplyTerms: r.supplyTerms?.slice(0, 400) }; c.ownerSince ??= now.toISOString(); save(s);
  await tellOwner(`Supplier reply for ${c.id}: ${o.name}`, `${c.airport}: ${o.name} answered.\n\nSUMMARY: ${o.reply.summary}\nPrice: ${r.priceUsdPerL ?? "none stated"} USD/L (${o.reply.basis === "fuel" ? "fuel only" : "delivered into-plane"}), valid until ${r.validUntil ?? "not stated (7 days at most)"}.\nPayment: ${r.paymentTerms ?? "not stated"}. Supply terms: ${r.supplyTerms ?? "not stated"}.\n\nFULL REPLY:\n${o.reply.text}\n\nReply "approve ${o.id}" to clear this supplier at this price (the quote is then prepared and comes back to you for approval), or "reject ${o.id}".`, `sourcing:${o.id}`); return `Reply from ${o.name} logged and sent to the owner.`;
}
const supplyOk = (q: Quote | undefined) => !!q;
/** The owner approves (or rejects) one supplier's offer: the supplier is cleared, its price enters the sheet, and the quote is drafted again. */
export async function decideOutreach(id: string, approve: boolean, now = new Date()): Promise<string> {
  const s = st(), caseId = id.split(".")[0], c = s.cases.find((x) => x.id.toUpperCase() === caseId.toUpperCase()), o = c?.outreaches.find((x) => x.id.toUpperCase() === id.toUpperCase()); if (!c || !o) return `no enquiry ${id}`; if (!o.reply) return `${o.id} has not answered yet`;
  if (!approve) { o.rejected = true; save(s); return `${o.id} rejected.`; } if (o.approved) return `${o.id} was already approved`;
  const p = o.reply.priceUsdPerL; if (p === undefined) return "REFUSED: that reply has no price: ask the supplier for one first"; if (!o.supplierId) return "REFUSED: the supplier is not on file";
  setSupplierStatus(o.supplierId, "approved", "internal");
  const until = o.reply.validUntil ?? day(new Date(now.getTime() + 7 * 864e5)), r = await recordQuote({ supplierId: o.supplierId, item: o.reply.basis === "fuel" ? "fuel" : "all_in", airport: c.airport, value: p, unit: "USD/L", receivedDate: day(now), validUntil: until, terms: [o.reply.paymentTerms && `payment: ${o.reply.paymentTerms}`, o.reply.supplyTerms && `supply: ${o.reply.supplyTerms}`].filter(Boolean).join("; ") || undefined, source: "email" }, "internal", now);
  if (!(r as any).ok) return `REFUSED: ${(r as any).error ?? "the price could not be recorded"}`;
  o.approved = true; c.status = "priced"; c.ownerChases = 0; delete c.ownerSince; save(s);
  const set = getSettings(); if (!set.marketing.airports.some((a) => a.icao === c.airport)) { set.marketing.airports.push({ icao: c.airport, city: getAirport(c.airport)?.name } as any); saveSettings(); await tellOwner(`New airport served: ${c.airport}`, `${c.airport} (${getAirport(c.airport)?.name ?? ""}) was added to the served list: ${o.name} is cleared there at ${p} USD/L. It now appears in the daily price list for clients without an airport restriction. Reminder: the supply agreement with ${o.name} still has to be signed by you.`, `airport:${c.airport}`); }
  computeDailyPrices(now); let out = `${o.id} approved: ${o.name} cleared at ${c.airport}, ${p} USD/L${o.reply.basis === "fuel" ? " (fuel only: depot and logistics costs are still needed for a price)" : ""}, valid to ${until}.`;
  const q = getQuote(c.quoteId); if (q && (q.status === "pending_owner" || q.status === "needs_info" || q.status === "sent" || q.status === "expired")) { const origin = { channel: q.channel, email: q.contact.email, phone: q.contact.phone, mailbox: q.mailbox, subject: q.threadSubject }; const d = draftQuote({ id: q.id }, origin as any, now); if (d.ok) { out += ` Quote ${d.quote.id} is prepared at ${d.quote.priceUsdPerL ?? "no price yet"}/L.`; void notifyAfter(d.quote, now).catch(() => undefined); } }
  return out;
}
/** The owner on a case with no offer: keep looking (another QUIET_HOURS) or close it now (the client is told we cannot help). */
export async function keepOrClose(caseId: string, keep: boolean, now = new Date()): Promise<string> {
  const s = st(), c = s.cases.find((x) => x.id.toUpperCase() === caseId.trim().toUpperCase()); if (!c || c.status === "closed") return `REFUSED: no open case ${caseId}`;
  if (keep) { c.keptAt = now.toISOString(); delete c.quietAskedAt; delete c.ownerSince; c.ownerChases = 0; save(s); audit({ type: "sourcing_kept", id: c.id }); return `${c.id}: still looking. You will be asked again in ${QUIET_HOURS} hours if no offer comes.`; }
  c.status = "closed"; c.closedNote = "closed by the owner"; save(s); audit({ type: "sourcing_closed_by_owner", id: c.id });
  await closeQuote(c.quoteId, `sourcing ${c.id}: closed by the owner, no supplier found`, now); return `${c.id} closed. The client is told we cannot help this time.`;
}
export async function approveMore(caseId: string): Promise<string> { const s = st(), c = s.cases.find((x) => x.id.toUpperCase() === caseId.toUpperCase()); if (!c) return `no case ${caseId}`; c.extraApproved = true; delete c.ownerSince; save(s); return `${c.id}: further enquiries approved.`; }
/** Owner WhatsApp: "approve S-0001.2", "reject S-0001.2", "approve more S-0001". */
export async function sourcingCommand(from: string, text: string): Promise<string | null> {
  { const k = /^\s*(keep|close)\s+(S-\d{4})\b/i.exec(text); if (k && isOwnerNumber(from)) return keepOrClose(k[2], /^keep$/i.test(k[1])); }
  const m = /^\s*(approve|reject|decline)\s+(more\s+)?(S-\d{4}(?:\.\d+)?)\b/i.exec(text); if (!m || !isOwnerNumber(from)) return null;
  return m[2] ? (/^approve$/i.test(m[1]) ? approveMore(m[3]) : "ok, no more enquiries for that case") : decideOutreach(m[3], /^approve$/i.test(m[1]));
}
/** Every tick: the client's "still working on it" after an hour, the owner reminded hourly, and the case closed if the owner stays silent for 6 hours. */
export async function sweepSourcing(now = new Date()): Promise<string[]> {
  const out: string[] = [], c0 = cfg();
  for (const c of cases(true)) {
    const q = getQuote(c.quoteId); if (!q) continue;
    if (!c.workingNoteSent && c.status !== "priced" && now.getTime() - Date.parse(c.started) >= c0.workingNoteMinutes * 60_000) { const s = st(), x = s.cases.find((y) => y.id === c.id)!; x.workingNoteSent = true; save(s); await clientNote(q, `We are still working on your Jet A-1 request (reference ${q.id}). We will come back to you as soon as we have a price.`).catch(() => undefined); out.push(`${c.id}: client told we are still working`); }
    { const quietFrom = Date.parse(c.keptAt ?? c.started), waiting = c.outreaches.some((o) => o.reply && !o.approved && !o.rejected);
      if (!c.ownerSince && !c.quietAskedAt && !waiting && c.status !== "priced" && now.getTime() - quietFrom >= QUIET_HOURS * 3_600_000) {
        const s = st(), x = s.cases.find((y) => y.id === c.id)!; x.quietAskedAt = x.ownerSince = now.toISOString(); save(s); c.ownerSince = x.ownerSince;
        const asked = realSent(c), tests = c.outreaches.length - asked;
        await tellOwner(`No supplier offer yet: ${c.id} ${c.airport}`, `${c.id} (${c.airport}, quote ${c.quoteId}) has had no supplier offer for ${QUIET_HOURS} hours. ${asked} enquir${asked === 1 ? "y was" : "ies were"} sent${tests ? ` (${tests} more recorded as test only, not sent)` : ""}.\n\nReply "keep ${c.id}" to keep looking for another ${QUIET_HOURS} hours, or "close ${c.id}" to tell the client we cannot help this time. You can also do this in tellus (Prices, Sourcing). Without an answer it is closed in 6 hours.`, `sourcing:${c.id}:quiet:${c.keptAt ?? ""}`);
        out.push(`${c.id}: owner asked to keep looking or close`);
      } }
    if (c.ownerSince) {
      const waited = now.getTime() - Date.parse(c.ownerSince), s = st(), x = s.cases.find((y) => y.id === c.id)!;
      if (waited >= 6 * 3_600_000) { x.status = "closed"; x.closedNote = "owner did not answer for 6 hours"; save(s); await closeQuote(q.id, `sourcing ${c.id}: the owner did not answer for 6 hours`, now); await tellOwner(`Closed ${c.id}`, `${c.id} (${c.airport}) was closed after 6 hours without your answer. The client was told we cannot help this time.`, `sourcing:${c.id}:closed`); out.push(`${c.id}: closed`); continue; }
      const due = Math.floor(waited / 3_600_000); if (due >= 1 && due > x.ownerChases && !chasesPaused(now)) { x.ownerChases = due; save(s); await tellOwner(`Waiting for you: ${c.id}`, `${c.id} (${c.airport}) is waiting for your approval (${due} hour${due > 1 ? "s" : ""}). Reply "recap" to see everything pending. After 6 hours the client is told we cannot help.`, `sourcing:${c.id}:chase${due}`); out.push(`${c.id}: owner chased`); }
    }
  }
  return out;
}
async function clientNote(q: Quote, text: string) { const { sendClientNote } = await import("./lifecycle.js"); return sendClientNote(q, `Re: your fuel request (${q.id})`, text); }
/** For Instinct: what to search for. No client, no price, no supplier names it did not find itself. */
export const sourcingForInstinct = () => cases(true).filter((c) => c.status !== "priced").map((c) => ({ caseId: c.id, airport: c.airport, airportName: getAirport(c.airport)?.name ?? null, city: (getAirport(c.airport) as any)?.city ?? null, country: (getAirport(c.airport) as any)?.country ?? null, upliftDate: c.upliftDate ?? null, enquiries: c.outreaches.length, limit: c.extraApproved ? null : MAX_OUTREACH, sentForReal: realSent(c), alreadyAsked: c.outreaches.map((o) => o.email.split("@")[1]) }));
/** For tellus: every case with its enquiries (sent or test-only) and replies. */
export const sourcingView = () => cases().slice(-30).reverse().map((c) => ({ id: c.id, airport: c.airport, quoteId: c.quoteId, status: c.status, started: c.started, quietAsked: !!c.quietAskedAt, closedNote: c.closedNote, outreaches: c.outreaches.map((o) => ({ id: o.id, name: o.name, email: o.email, testOnly: !!o.testOnly, foundBy: o.foundBy, sourceUrl: o.sourceUrl, sentAt: o.sentAt, replied: !!o.reply, priceUsdPerL: o.reply?.priceUsdPerL, approved: !!o.approved, rejected: !!o.rejected })) }));
/** Offers from sourcing replies that wait for the owner (approve = the supplier is cleared at that price). */
export const pendingOffers = () => cases(true).flatMap((c) => c.outreaches.filter((o) => o.reply && !o.approved && !o.rejected).map((o) => ({ id: o.id, caseId: c.id, airport: c.airport, supplier: o.name, email: o.email, priceUsdPerL: o.reply!.priceUsdPerL ?? null, basis: o.reply!.basis, validUntil: o.reply!.validUntil ?? null, paymentTerms: o.reply!.paymentTerms ?? null, summary: o.reply!.summary, at: o.reply!.at })));
/** The outreach a sender's address belongs to, in an open case. */
export const outreachFor = (email: string) => { const e = email.trim().toLowerCase(); for (const c of cases(true)) { const o = c.outreaches.find((x) => x.email === e && !x.testOnly); if (o) return { caseId: c.id, airport: c.airport, outreachId: o.id }; } return null; };
export const openSourcing = () => cases(true).map((c) => ({ id: c.id, airport: c.airport, quote: c.quoteId, asked: c.outreaches.length, replies: c.outreaches.filter((o) => o.reply).length, awaitingOwner: !!c.ownerSince }));
void supplyOk;
