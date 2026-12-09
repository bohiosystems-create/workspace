import { withCostRef } from "./usage.js";
import { audit } from "./audit.js";
import { sendMail } from "./mail.js";
import { parseUtc } from "./clock.js";
import { ownerMailbox } from "./outreach.js";
import { tellOwner } from "./ownerNotify.js";
import { getSettings } from "./settings.js";
import * as Q from "./quoting.js";
import * as L from "./logistics.js";
import { fillFromText, checkClientWords } from "./instinctApi.js";
import { holdAccept, pendingAccept, decideAccept } from "./instinctGuard.js";
import { scanAircraft, scanRegistration, scanQuantities, resolveDate } from "./extract.js";
import { looksInternal } from "./instinctRelay.js";
import { judgeAcceptance } from "./replyJudge.js";

/**
 * The quote mailbox handled by the server itself, with no Instinct hop (Instinct keeps sourcing, reports and the owner's assistant):
 *  - a new request: the quotation is drafted straight from the client's words (code readers, then the AI reader checks them), and the owner is told;
 *  - a reply that names one of the sender's quotes (Q-0001, or the job U-0001):
 *      the quote still needs details   -> the answer is read and the draft completed,
 *      the quote was sent + "we accept" -> the acceptance is held and the owner asked at once (email and WhatsApp), the client told it is being confirmed,
 *      a job is already open           -> the flight details are read and added to the job,
 *      anything else                    -> passed to the owner by email.
 * Nothing here prices, approves or confirms fuel on its own (except a safe acceptance when the owner switched that on: see autoConfirm).
 */
export type Who = { email?: string; phone?: string };
export type Via = { channel: "email" | "whatsapp" | "sms"; mailbox?: string; subject?: string };

const ids = (t: string) => [...t.matchAll(/\b([QU])-(\d{4,})\b/gi)].map((m) => `${m[1].toUpperCase()}-${m[2]}`);
const mine = (q: Q.Quote | undefined, w: Who) => !!q && !!((w.email && q.contact.email?.toLowerCase() === w.email.toLowerCase()) || (w.phone && q.contact.phone && q.contact.phone.replace(/\D/g, "") === w.phone.replace(/\D/g, "")));
/** The one quote of this sender that the message is about: the subject first ("Re: Quotation Q-0006"), then the text. */
export function quoteRefIn(subject: string, body: string, w: Who): Q.Quote | undefined {
  for (const part of [subject, body]) {
    const qs = [...new Set(ids(part).map((id) => (id.startsWith("U-") ? L.getJob(id)?.quoteId : id)).filter(Boolean) as string[])].map((id) => Q.getQuote(id)).filter((q) => mine(q, w)) as Q.Quote[];
    if (qs.length === 1) return qs[0]; if (qs.length > 1) return undefined;
  }
  return undefined;
}

const NO = /\b(not|don'?t|do not|cannot|can'?t|won'?t|unable to|no longer|declin\w*|reject\w*)\b[^.\n]{0,25}\b(accept|approve|confirm|proceed|go ahead|book)/i;
/** The client's words accept the quotation as it stands: the AI judge decides (replyJudge.ts); a plain refusal nearby is a no without asking it. */
export async function acceptsQuote(text: string): Promise<boolean> { if (NO.test(text)) return false; const j = await judgeAcceptance(text); audit({ type: "accept_judged", accepts: j.accepts, why: j.why }); return j.accepts; }

const LINE = (labels: string) => new RegExp(`^\\s*[-*•]?\\s*(?:${labels})\\s*[:=\\-–]\\s*(.+?)\\s*$`, "im");
const lab = (t: string, labels: string) => LINE(labels).exec(t)?.[1];
/** A time the logistics desk can read (UTC), or nothing. "local" times are left for the client to restate in UTC. */
function stamp(v: string | undefined, now: Date): string | undefined {
  if (!v || /\blocal\b|\bLT\b/i.test(v)) return undefined;
  if (/^\s*\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(v) && !Number.isNaN(parseUtc(v))) return v.trim().slice(0, 40); // only a full date with a year as written; "20 Dec 14:30Z" is rebuilt below (a missing year must not become 2001)
  const tm = /\b(\d{1,2})[:h.]?(\d{2})\s*(z|utc|gmt)?\b/i.exec(v.replace(/\b\d{4}-\d{2}-\d{2}\b/, "")), dPart = v.replace(/\b\d{1,2}[:h.]\d{2}\s*(z|utc|gmt)?\b/i, "").replace(/\b\d{4}\s*(z|utc|gmt)\b/i, "").trim();
  const d = /\b\d{4}-\d{2}-\d{2}\b/.exec(v)?.[0] ?? resolveDate(dPart, now)?.iso; if (!d || !tm || +tm[1] > 23 || +tm[2] > 59) return undefined;
  return `${d} ${tm[1].padStart(2, "0")}:${tm[2]} UTC`;
}
/** Flight details from the client's words: labelled lines first ("ETA: 21 Dec 14:30Z"), then a single clear answer anywhere in the text. */
export function scanFlightDetails(text: string, now = new Date()): Omit<L.SaleInput, "quoteId"> {
  const out: Omit<L.SaleInput, "quoteId"> = {};
  out.registration = scanRegistration(text);
  out.aircraftType = lab(text, "aircraft(?:\\s*type)?|a\\/c(?:\\s*type)?|type") ? scanAircraft(lab(text, "aircraft(?:\\s*type)?|a\\/c(?:\\s*type)?|type")!) ?? lab(text, "aircraft(?:\\s*type)?|a\\/c(?:\\s*type)?|type")!.slice(0, 60) : scanAircraft(text);
  out.eta = stamp(lab(text, "eta|arrival|arriving|arrives"), now); out.etd = stamp(lab(text, "etd|departure|departing|departs"), now);
  out.itinerary = lab(text, "itinerary|route|routing")?.slice(0, 200) ?? /\b[A-Z]{3,4}(?:\s*(?:-|–|>|->|to)\s*[A-Z]{3,4}){1,6}\b/.exec(text)?.[0];
  { const v = lab(text, "quantity|qty|litres|liters|fuel(?:\\s*required)?|uplift"), l = [...new Set(scanQuantities(v ?? text).filter((x) => x.litres && x.trust === "proven").map((x) => x.litres!))]; if (l.length === 1) { out.quantity = l[0]; out.unit = "litres"; } }
  out.operatorName = lab(text, "operator|operator name|company")?.slice(0, 100);
  { const c = lab(text, "crew(?:\\s*name)?|captain|pic|pilot(?:\\s*in\\s*command)?|crew contact"); if (c) { out.crewName = c.replace(/[,;(].*$/, "").replace(/\+?\d[\d\s-]{6,}\d/, "").replace(/\S+@\S+/, "").trim().slice(0, 80) || undefined; const ph = /\+?\d[\d\s-]{6,}\d/.exec(c)?.[0]; if (ph) out.crewPhone = ph.replace(/\s+/g, " "); const em = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i.exec(c)?.[0]; if (em) out.crewEmail = em; } }
  { const ph = lab(text, "crew\\s*(?:phone|mobile|tel|number)|captain'?s?\\s*(?:phone|mobile)|phone|mobile|tel"); if (ph && !out.crewPhone && /\d{7,}/.test(ph.replace(/\D/g, ""))) out.crewPhone = ph.slice(0, 40); }
  { const em = lab(text, "crew\\s*e-?mail|captain'?s?\\s*e-?mail"); if (em && /@/.test(em)) out.crewEmail = em.trim().slice(0, 120); }
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined && v !== "")) as Omit<L.SaleInput, "quoteId">;
}
/** Only what confirmSale will take: a quantity within 10% of the quote, an ETA not in the past, a plausible registration. The rest is asked again. */
function usable(d: Omit<L.SaleInput, "quoteId">, q: Q.Quote, now: Date): Omit<L.SaleInput, "quoteId"> {
  const x = { ...d };
  if (x.quantity !== undefined && q.litres && (x.quantity < q.litres * 0.9 || x.quantity > q.litres * 1.1)) { delete x.quantity; delete x.unit; }
  if (x.eta && parseUtc(x.eta) < now.getTime() - 36e5) delete x.eta; if (x.etd && parseUtc(x.etd) < now.getTime() - 36e5) delete x.etd;
  if (x.eta && x.etd && parseUtc(x.etd) < parseUtc(x.eta)) delete x.etd;
  if (x.registration && !/^[A-Z0-9-]{2,10}$/.test(x.registration.toUpperCase().replace(/\s+/g, ""))) delete x.registration;
  if (x.crewEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x.crewEmail)) delete x.crewEmail;
  return x;
}

async function toOwner(subject: string, body: string, ref: string) { const to = ownerMailbox(); if (!to) return; try { await sendMail({ to, subject, body, kind: "report", ref, gate: { audience: "owner" } }); } catch (e) { audit({ type: "intake_owner_mail_failed", error: String(e).slice(0, 120) }); } }
const re = (q: Q.Quote, via: Via) => `Re: ${(via.subject || q.threadSubject || "your fuel request").replace(/^\s*re:\s*/i, "").slice(0, 140)}`;

/** A new request: draft the quotation from the client's words. The owner is told by Q.notifyAfter, as before. */
export async function quoteFromWords(text: string, w: Who, via: Via, now = new Date()): Promise<Q.Quote | undefined> {
  if (looksInternal(text)) { audit({ type: "inbound_internal_withheld", channel: via.channel }); await toOwner("Withheld: internal text arrived as a client message", `${w.email ?? w.phone} sent a message containing our internal wording (margin, floor or an approval code). No quotation was opened and nothing was answered.`, "intake"); return undefined; }
  const ff = fillFromText(text, {}, now);
  const r = Q.draftQuote({ airport: ff.airport, airportQuestion: ff.airportQuestion, litres: ff.litres, upliftDate: ff.upliftDate, aircraft: ff.aircraft, registration: ff.registration, company: lab(text, "company|operator")?.slice(0, 100), contactName: lab(text, "name|contact(?:\\s*name)?")?.slice(0, 80), requestSummary: text.slice(0, 400) }, { channel: via.channel, email: w.email, phone: w.phone, mailbox: via.mailbox, subject: via.subject }, now);
  if (!r.ok) { audit({ type: "intake_draft_refused", error: r.error.slice(0, 120) }); await toOwner(`Request not quoted: ${w.email ?? w.phone}`, `A request came in but no quotation could be opened: ${r.error}.\n\nTheir words:\n\n${text.slice(0, 3000)}`, "intake"); return undefined; }
  const id = r.quote.id, prev = Q.getQuote(id)?.requestText, words = prev && prev !== "(revised)" && prev !== text ? `${prev}\n\n[client's next message]\n${text}` : text;
  await withCostRef(id, async () => { Q.attachRequest(id, words, now); await checkClientWords(id, words, now); await Q.notifyAfter(Q.getQuote(id)!, now); });
  audit({ type: "intake_quote_drafted", id, status: Q.getQuote(id)?.status }); return Q.getQuote(id);
}

/** A reply about one of the sender's quotes. Returns what was done (for the audit log and tests). */
export async function handleClientReply(q: Q.Quote, text: string, w: Who, via: Via, now = new Date()): Promise<"details_added" | "accept_held" | "accept_auto" | "completed" | "passed_to_owner"> {
  return withCostRef(q.revisionOf ?? q.id, async () => {
    const job = L.listJobs().find((j) => j.quoteId === q.id && j.status !== "cancelled");
    if (job) { // the sale is confirmed: whatever details the reply gives go on the job
      const d = usable(scanFlightDetails(text, now), q, now);
      if (Object.keys(d).length && job.status !== "fuelled") { const r = await L.confirmSale({ quoteId: q.id, ...d }, { channel: q.channel, email: w.email, phone: w.phone }, now);
        if (r.ok) { audit({ type: "intake_job_details", job: job.id, fields: Object.keys(d) }); if (Object.keys(d).length < 3 || r.missing.length) await toOwner(`${job.id}: client wrote`, `${clientOf(q)} wrote about ${job.id} (${q.id}). Read and added: ${Object.keys(d).join(", ")}.${r.missing.length ? ` Still missing: ${r.missing.map((k) => L.REQUIRED_LABELS[k] ?? k).join("; ")}.` : ""}\n\nTheir words:\n\n${text.slice(0, 3000)}`, job.id); return "details_added"; }
        audit({ type: "intake_job_details_refused", job: job.id, error: r.error.slice(0, 120) }); }
      await toOwner(`${job.id}: client wrote`, `${clientOf(q)} wrote about ${job.id} (${q.id}). Nothing was changed automatically; update the job in tellus (Logistics) if needed.\n\nTheir words:\n\n${text.slice(0, 3000)}`, job.id); return "passed_to_owner";
    }
    if (q.status === "needs_info") { const r = await quoteFromWords(text, w, via, now); return r ? "completed" : "passed_to_owner"; } // the answer to our question: the draft is read again
    if ((q.status === "sent" || (q.status === "expired" && q.sent)) && (await acceptsQuote(text))) {
      const first = !pendingAccept(q.id), d = usable(scanFlightDetails(text, now), q, now), h = await holdAccept(q.id, d, now);
      if (!h.ok) { await toOwner(`Acceptance of ${q.id} could not be recorded`, `${clientOf(q)} accepted ${q.id}, but it could not be held for you: ${h.error}.\n\nTheir words:\n\n${text.slice(0, 3000)}`, q.id); return "passed_to_owner"; }
      audit({ type: "intake_accept", quote: q.id, first, fields: Object.keys(d) });
      if (await autoConfirm(q, w, d, now)) return "accept_auto";
      if (first) { const p = pendingAccept(q.id), missing = p ? L.missingDetails(detailsOf(p.details)) : [];
        try { await Q.messageClient(q.id, re(q, via), `Thank you: we have your acceptance of ${q.id} and are confirming your fuel now. We will write again shortly.${missing.length ? `\n\nTo arrange the fuel with the refuelling team, please also send:\n${missing.map((k) => `- ${L.REQUIRED_LABELS[k] ?? k}`).join("\n")}` : ""}`); } catch (e) { audit({ type: "intake_accept_note_failed", quote: q.id, error: String(e).slice(0, 120) }); } }
      return "accept_held";
    }
    if (pendingAccept(q.id)) { const d = usable(scanFlightDetails(text, now), q, now); if (Object.keys(d).length) { await holdAccept(q.id, d, now); audit({ type: "intake_accept_details", quote: q.id, fields: Object.keys(d) }); } }
    await toOwner(`Client replied on ${q.id}`, `${clientOf(q)} replied about ${q.id} (${q.airport ?? "?"}, ${q.status}). It was not read as an acceptance, so nothing was changed. Answer them yourself, or tell the owner desk what to do.\n\nTheir words:\n\n${text.slice(0, 3000)}`, q.id);
    audit({ type: "intake_reply_to_owner", quote: q.id }); return "passed_to_owner";
  });
}
const clientOf = (q: Q.Quote) => q.contact.company ?? q.contact.name ?? q.contact.email ?? q.contact.phone ?? "The client";
const detailsOf = (d: Omit<L.SaleInput, "quoteId">): L.Details => ({ aircraftType: d.aircraftType, registration: d.registration, eta: d.eta, etd: d.etd, itinerary: d.itinerary, litres: d.quantity, operatorName: d.operatorName, crewName: d.crewName, crewPhone: d.crewPhone, crewEmail: d.crewEmail });

/**
 * Off unless the owner switched it on (Settings, after launch). An acceptance is confirmed without waiting only when every check passes:
 * it came from the address the quote went to, the quote is still valid, the litres are within the quote, and every flight detail is there.
 * The owner is told at once and can cancel the job in tellus.
 */
export async function autoConfirm(q: Q.Quote, w: Who, d: Omit<L.SaleInput, "quoteId">, now = new Date()): Promise<boolean> {
  if (!getSettings().quotes.autoConfirmAccept) return false;
  const p = pendingAccept(q.id); if (!p) return false; const all = detailsOf(p.details);
  const why = [!(w.email && q.contact.email && w.email.toLowerCase() === q.contact.email.toLowerCase()) && "not from the address the quote went to", !(q.status === "sent" && q.validUntil && q.validUntil >= now.toISOString().slice(0, 10)) && "the quote is no longer valid",
    !(all.litres && q.litres && all.litres <= q.litres) && "the litres are missing or above the quote", L.missingDetails(all).length && "flight details are missing"].filter(Boolean) as string[];
  if (why.length) { audit({ type: "accept_auto_skipped", quote: q.id, why }); return false; }
  const r = await decideAccept(q.id, true, now); if (!/sale confirmed/.test(r)) { audit({ type: "accept_auto_failed", quote: q.id, result: r.slice(0, 120) }); return false; }
  audit({ type: "accept_auto_confirmed", quote: q.id, detailFields: Object.keys(d).length });
  await tellOwner(`Confirmed automatically: ${q.id}`, `${clientOf(q)} accepted ${q.id} and every check passed (same address, quote valid, ${all.litres?.toLocaleString("en-US")} L within the quote, flight details complete), so it was confirmed without waiting: ${r}\n\nIf anything is wrong, cancel the job in tellus (Logistics). Switch this off in Settings, Quotes.`, `accept-auto:${q.id}`).catch(() => undefined);
  return true;
}
