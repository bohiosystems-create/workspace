import { chaseOwner } from "./ownerNotify.js";
import { prelaunch, prelaunchTester } from "./prelaunch.js";
import { utcDay } from "./clock.js";
import type { Extraction } from "./extract.js";
import { lineTotalUsd } from "./money.js";
import { randomBytes } from "node:crypto";
import { audit } from "./audit.js";
import { queueRelay } from "./instinctRelay.js";
import { talksToAi } from "./injection.js";
import { loadJson, saveJson } from "./persist.js";
import { sendMail, type Thread } from "./mail.js";
import { mailboxOf } from "./mailboxes.js";
import { getSettings, saveSettings, type QuoteTemplate } from "./settings.js";
import { isSuppressed, ownerMailbox, ownerAddressList } from "./outreach.js";
import { sendWhatsAppText, waConfigured, digits } from "./whatsapp.js";
import { isOwnerNumber } from "./lines.js";
import { currentSheet, priceFor } from "./dailyPrice.js";
import { discountOf, maxBuy, floorInForce, standardMarkup, floorMarkup, feeLift, liftLost } from "./pricingModel.js";
import { addTask } from "./procurement.js";
import { parseUtc } from "./clock.js";
import { chasesPaused } from "./pause.js";
import { callOwner } from "./twilio.js";
import { awayVerdict, countAway } from "./away.js";
import { quotePdf, type PdfInput } from "./quotePdf.js";
import { isTestQuote } from "./supplierGuard.js";
import { onQuoteDrafted } from "./supplierChoice.js";
import { sendSms } from "./twilio.js";
import { ceilingFor } from "../data/ceilings.js";
import { densityAt, litresFromMass, LB_PER_KG } from "../data/density.js";
import { findTank } from "../data/aircraft.js";
import { customers } from "../data/store.js";
import { getAirport } from "../data/airports.js";
import { PRICING } from "../knowledge/pricing.js";
import type { Session } from "./types.js";

/**
 * Inbound quotation requests for jet fuel at the airports MBAP serves.
 * The agent understands the request and fills a draft. CODE then:
 *  - sets the price from the CFO's daily sheet (sell price per airport): the agent never types a price; a customer's own price is only a request that code answers within the floor,
 *  - fills the quotation from the template (no cost, margin or partner detail exists anywhere in it),
 *  - holds it for the owner (approve, edit the price, decline) unless auto-send is on AND every rule below is met,
 *  - refuses to send while any required template field is empty.
 * Only the owner can approve or edit. Customers, scheduled jobs and the agent cannot.
 */
/** Jet A-1 is the only product m.b.a.p. sells. A request that does not name a product means Jet A-1. */
export const isJetA1 = (product?: string) => !product || !product.trim() || /^(jet\s*-?\s*a-?1|jeta1|jet\s*fuel|jet|kerosene|jet a-?1 fuel)$/i.test(product.trim()) || /\bjet\s*-?\s*a-?1\b/i.test(product);
export type QStatus = "needs_info" | "pending_owner" | "sent" | "declined" | "expired";
export interface Contact { name?: string; company?: string; email?: string; phone?: string }
export interface Quote {
  /** made in test mode: a test quote for good, even after launch */ test?: boolean;
  id: string; created: string; updated: string; status: QStatus; channel: "email" | "whatsapp" | "sms" | "panel" | "instinct"; contact: Contact;
  airport?: string; airportName?: string; product: string; litres?: number; upliftDate?: string; aircraft?: string; /** the aircraft registration (tail number) the client gave */ registration?: string; request: string; requestedPrice?: number;
  /** regulated ceiling in force at the airport when quoted */ ceilingUsdPerL?: number; ceilingAdvisoryUsdPerL?: number; tooLowForCeiling?: boolean; /** the client asked in kg or lb: weight shown on the quote only then, and only with the supplier density */ asked?: { mass: number; unit: "kg" | "lb"; kgPerL: number };
  priceUsdPerL?: number; /** the CFO sheet price when the quote was drafted: a lower price is a discount charged to the launch budget */ standardUsdPerL?: number; /** our cost per litre on the sheet when the quote was priced (for the fee earned) */ costUsdPerL?: number; /** what the client pays now, told by the owner */ clientPriceUsdPerL?: number; totalUsd?: number; /** the owner took this quote to the absolute floor on purpose */ strategic?: boolean; validUntil?: string; flags: string[]; missing: string[]; mailbox?: string; threadSubject?: string;
  revisionOf?: string; edited?: boolean; sent?: { at: string; by: "owner" | "auto"; via: string }; decided?: { at: string; note?: string }; infoRequests: number; ownerNotified?: boolean; emailCode?: string; counters?: number; requestText?: string; dueBy?: string; prepared?: { by: string; sheetDate: string; at: string }; checks?: Check[]; review?: { by: string; ok: boolean; issues: string[]; at: string }; chases?: number; called?: boolean; clientAt?: string; clientChases?: number; clientChaseAt?: string; closedNo?: boolean; declinedSent?: boolean; confirmed?: { at: string; jobId: string }; /** how code and the AI readers read the client's own words (see extract.ts) */ extraction?: Extraction & { mismatch: string[] }; /** the client's email thread: every email about this enquiry is a reply in it (one conversation in the client's mailbox) */ thread?: Thread; /** questions we asked the client that are not answered yet: the quote stays needs_info until they are */ openQuestions?: string[]; /** flight details we asked the client for after acceptance, so the logistics desk does not ask again */ detailsAsked?: { at: string; items: string[] }; /** the exact questions last asked, so the same ones are never sent twice in a row */ askedFor?: string;
}
export interface Check { id: string; ok: boolean; detail: string; /** a failing hard check blocks sending, for everyone */ hard: boolean }
interface Store { seq: number; quotes: Quote[]; processed: string[]; acks: Record<string, number>; promises: Record<string, { dueBy: string; text: string; at: string }> }
const st = (): Store => { const s = loadJson<Store>("quotes", { seq: 0, quotes: [], processed: [], acks: {}, promises: {} }); s.promises ??= {}; return s; };
const save = (s: Store) => saveJson("quotes", s);
const c3 = (n: number) => Math.ceil(n * 1000 - 1e-9) / 1000;
const day = utcDay; // the one clock (clock.ts)
const clean = (v: unknown, n = 200): string | undefined => { const t = String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n); return t || undefined; };
const TBC = "[TO BE CONFIRMED BY MBAP]";

export const cfg = () => getSettings().quotes;
/** Template fields without which nothing may be sent. */
export const REQUIRED: (keyof QuoteTemplate)[] = ["legalName", "address", "email", "signatoryName", "signatoryTitle", "productSpec", "deliveryTerms", "paymentTerms", "taxesText"];
export const templateMissing = (): string[] => REQUIRED.filter((k) => !cfg().template[k].trim());
/** Template gaps that stop this quote. A TEST quote goes out with the gaps shown as placeholders, so tests can run before the template is finished. */
const templateGaps = (q: Quote): string[] => (isTestQuote(q) ? [] : templateMissing());
export const servedAirports = () => getSettings().marketing.airports.map((x) => x.icao);
export const isServed = (icao: string) => servedAirports().includes(icao.toUpperCase());
const airportCfg = (icao: string) => cfg().airports.find((a) => a.icao === icao);
const lastTime = (q: Quote) => q.updated;
/** The very bottom for an airport: the CFO's floor, else just above the company-model cost. */
/** The day a quotation is for: the uplift date. A different day is a new quotation. Never later than the day a supplier price behind it stops being valid. */
export function validFor(q: { upliftDate?: string }, row: { validThrough?: string } | null, now = new Date()): { until: string; flags: string[] } {
  const flags: string[] = [], today = day(now), t = q.upliftDate?.trim(); let up: string | undefined;
  if (t) { const hasYear = /\b\d{4}\b/.test(t); let ms = parseUtc(hasYear ? t : `${t} ${now.getUTCFullYear()}`); if (!Number.isNaN(ms) && !hasYear && ms < Date.parse(today) - 864e5) ms = parseUtc(`${t} ${now.getUTCFullYear() + 1}`); if (!Number.isNaN(ms)) up = new Date(ms).toISOString().slice(0, 10); }
  let until = up && up >= today ? up : today; if (up && up < today) flags.push(`uplift date ${up} is in the past`);
  if (row?.validThrough && row.validThrough < until) { flags.push(`the supplier's price is valid only to ${row.validThrough}, before the uplift date: ask the supplier before this goes out`); until = row.validThrough >= today ? row.validThrough : today; }
  return { until, flags };
}
/** The floor for an airport on a day: its landed cost + the lower of the floor in force and that day's fee. */
const floorFor = (icao?: string, now = new Date(), date?: string) => { const r = icao ? priceFor(icao, now) : null; return r ? c3(r.costUsdPerL + floorMarkup(date ?? now, now)) : Number.POSITIVE_INFINITY; }; // no cost known for the airport: no price passes (never a generic built-in cost)
const floorOf = (q: { airport?: string; strategic?: boolean; validUntil?: string }, now = new Date()) => q.strategic ? ((q.airport ? priceFor(q.airport, now)?.absoluteFloorUsdPerL : undefined) ?? Number.POSITIVE_INFINITY) : floorFor(q.airport, now, q.validUntil);

/** Quotes past their validity are expired when read. */
function sweep(s: Store, now: Date): boolean { let ch = false; for (const q of s.quotes) if (q.status === "sent" && q.validUntil && q.validUntil < day(now)) { q.status = "expired"; ch = true; } return ch; }
export function listQuotes(status?: QStatus, now = new Date()): Quote[] { const s = st(); if (sweep(s, now)) save(s); return s.quotes.filter((q) => !status || q.status === status).sort((a, b) => lastTime(b).localeCompare(lastTime(a))); }
/** Keep the client's own words with the quote: the checks compare the quote against them. */
/** The client's latest email in this enquiry's thread: the next email we send replies to it. Revisions keep the same thread. */
export function setThread(id: string, t: Thread) { const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return; const prev = q.thread; q.thread = { ...t, conversationId: t.conversationId ?? prev?.conversationId, subject: (prev?.subject ?? t.subject)?.slice(0, 150) }; save(s); }
/** The thread of a quote, or of the quote it revises (a new quotation in the same conversation stays in it). */
export function threadOf(q: Quote): Thread | undefined { let x: Quote | undefined = q; for (let i = 0; x && i < 5; i++) { if (x.thread) return x.thread; x = x.revisionOf ? getQuote(x.revisionOf) : undefined; } return undefined; }
export function attachRequest(id: string, text: string, now = new Date()) { const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return; q.requestText = text.slice(0, 1500); if (q.status === "pending_owner") q.checks = verifyQuote(q, now); save(s); }
/** Store how the client's words were read. Questions and mismatches keep the quote from going out on its own and are shown to the owner. */
export function attachExtraction(id: string, x: Extraction, mismatch: string[], warnings: string[]) { const s = st(), q = s.quotes.find((y) => y.id === id); if (!q) return; q.extraction = { ...x, warnings: [...x.warnings, ...warnings], mismatch }; save(s); }
/** Why the client's own words do not yet prove the numbers, or null. Every number must be proven by code or looked up in our own data; anything only an AI could read waits for the owner. */
export function extractionBlocker(q: Quote): string | null {
  const x = q.extraction; if (!x) return q.channel === "instinct" || q.requestText ? "the client's words were not checked" : null;
  if (x.mismatch.length || x.questions.length) return "the client's words raise a question";
  const lit = x.evidence.find((e) => e.field === "litres" || e.field === "mass"), ap = x.evidence.find((e) => e.field === "airport");
  if (!lit) return "the quantity was not found in the client's words"; if (!ap) return "the airport was not found in the client's words";
  const soft = x.evidence.find((e) => e.trust === "interpreted"); return soft ? `the ${soft.field} was only read by AI ("${soft.source.slice(0, 40)}")` : null;
}
const evidenceLines = (q: Quote) => { const x = q.extraction; if (!x) return q.requestText ? "\nClient's words: NOT CHECKED." : "";
  const tag: Record<string, string> = { proven: "proven by code", looked_up: "looked up", interpreted: "READ BY AI ONLY, check it" };
  return `\nFrom the client's own words:${x.evidence.map((e) => `\n  ${e.field}: ${typeof e.value === "number" ? e.value.toLocaleString("en-US") : e.value} [${tag[e.trust]}] from "${e.source}"${e.note ? ` (${e.note})` : ""}`).join("") || " nothing could be read"}${[...x.mismatch, ...x.questions].map((m) => `\n  QUESTION for the client: ${m}`).join("")}${x.warnings.map((w) => `\n  note: ${w}`).join("")}`; };
export const getQuote = (id: string): Quote | undefined => st().quotes.find((q) => q.id === id);
export const openQuotesFor = (c: { email?: string; phone?: string }): Quote[] => st().quotes.filter((q) => ["needs_info", "pending_owner", "sent"].includes(q.status) && ((c.email && q.contact.email?.toLowerCase() === c.email.toLowerCase()) || (c.phone && q.contact.phone && digits(q.contact.phone) === digits(c.phone))));

export interface DraftInput { id?: string; airport?: string; registration?: string; /** asked instead of the plain "which airport" when the client's words fit more than one served airport */ airportQuestion?: string; litres?: number; product?: string; upliftDate?: string; aircraft?: string; company?: string; contactName?: string; requestSummary?: string; requestedPriceUsdPerL?: number; /** the client wants a full tank of this aircraft: litres come from the tank table when none were given */ fullTank?: boolean; /** the client asked for the quantity in kg or lb */ mass?: number; massUnit?: "kg" | "lb"; /** questions for the client from reading their words (an ambiguity, a contradiction): while any is open the quote stays needs_info. Undefined keeps the current ones. */ questions?: string[] }
export interface Origin { channel: Quote["channel"]; email?: string; phone?: string; mailbox?: string; subject?: string }

/** Build or update a quotation draft. The price is the code's, never the agent's. */
export function draftQuote(i: DraftInput, o: Origin, now = new Date()): { ok: true; quote: Quote; autoSent?: boolean } | { ok: false; error: string } {
  const s = st(); let q: Quote | undefined;
  const contactOk = o.channel === "panel" || o.email || o.phone; if (!contactOk) return { ok: false, error: "no reply address: the request must come from an email address or WhatsApp number" };
  if (o.email && isSuppressed(o.email)) return { ok: false, error: "this sender unsubscribed: do not contact" };
  if (i.id) { q = s.quotes.find((x) => x.id === i.id); if (!q) return { ok: false, error: "unknown quote id" }; if (!sameContact(q.contact, o) && o.channel !== "panel") return { ok: false, error: "that quote belongs to someone else" }; }
  else q = s.quotes.find((x) => x.status === "needs_info" && sameContact(x.contact, o)); // the answer to our question completes it
  if (q && q.status === "sent" || q?.status === "expired" || q?.status === "declined") { const prev = q; q = undefined; i = { ...prev, airport: i.airport ?? prev.airport, litres: i.litres ?? prev.litres, upliftDate: i.upliftDate ?? prev.upliftDate, aircraft: i.aircraft ?? prev.aircraft, requestSummary: i.requestSummary, requestedPriceUsdPerL: i.requestedPriceUsdPerL, company: i.company, contactName: i.contactName, id: undefined } as DraftInput; (o as any).revisionOf = prev.id; }
  if (q?.status === "pending_owner" && q.sent) return { ok: false, error: "already sent" };
  if (q && i.id && (q.extraction || q.requestText)) { q.extraction = undefined; q.review = undefined; q.requestText ??= "(revised)"; } // a revision: the old reading of the client's words (and the review of the old numbers) no longer proves the new numbers, so it stays held until re-read
  const recent = s.quotes.filter((x) => sameContact(x.contact, o) && Date.parse(x.created) > now.getTime() - 864e5).length;
  if (!q && recent >= 10) return { ok: false, error: "too many requests from this sender today: a person will follow up" };
  if (!q && s.quotes.filter((x) => x.status === "pending_owner" || x.status === "needs_info").length >= 200) return { ok: false, error: "200 quotes are already open: the owner must clear some" };
  const isNew = !q, wasNeeds = q?.status === "needs_info", pr = takePromise(s, o);
  q ??= { id: `Q-${String(++s.seq).padStart(4, "0")}`, created: now.toISOString(), updated: now.toISOString(), status: "needs_info", channel: o.channel, contact: { email: o.email?.toLowerCase(), phone: o.phone }, product: "Jet A-1", request: "", flags: [], missing: [], infoRequests: 0, mailbox: o.mailbox, threadSubject: clean(o.subject, 150), revisionOf: (o as any).revisionOf, ...(prelaunch() ? { test: true } : {}) };
  if (q.status === "pending_owner" && !isNew) q.edited = q.edited ?? false;
  q.contact = { ...q.contact, name: clean(i.contactName, 80) ?? q.contact.name, company: clean(i.company, 100) ?? q.contact.company };
  const known = customerFor(q.contact); if (known) { q.contact.company ??= known.name; q.contact.name ??= known.contactName; }
  if (i.airport) { const a = getAirport(i.airport.trim()); if (a) { q.airport = a.icao; q.airportName = a.name; } else q.flags.push(`airport "${clean(i.airport, 30)}" is not in the directory`); }
  if (i.litres !== undefined) q.litres = Number.isFinite(i.litres) && i.litres > 0 && i.litres <= 5_000_000 ? Math.round(i.litres) : undefined;
  let tankFlag = "";
  if (i.fullTank && !(i.litres && i.litres > 0)) { const t = findTank(clean(i.aircraft, 60) ?? q.aircraft ?? ""); if (t) { q.litres = t.litres; tankFlag = `full tank of ${t.name}: ${t.litres.toLocaleString("en-US")} L (${t.usg.toLocaleString("en-US")} US gal)${t.approx ? ", capacity approximate" : ""}`; } }
  if (i.mass && i.mass > 0 && i.massUnit && !(i.litres && i.litres > 0)) { const d = q.airport ? densityAt(q.airport) : undefined;
    if (d) { q.litres = litresFromMass(i.mass, i.massUnit, d.kgPerL); q.asked = { mass: i.mass, unit: i.massUnit, kgPerL: d.kgPerL }; tankFlag += `${tankFlag ? "; " : ""}quantity asked in ${i.massUnit}: ${i.mass.toLocaleString("en-US")} ${i.massUnit} at ${d.kgPerL} kg/L (${d.source}, ${d.at}) = ${q.litres.toLocaleString("en-US")} L`; }
    else { q.litres = undefined; q.asked = undefined; tankFlag += `${tankFlag ? "; " : ""}the client asked in ${i.massUnit} and we have no supplier density for ${q.airport ?? "the airport"}: ask the supplier for its density, nothing is quoted by weight until then`; if (q.airport) void addTask({ kind: "decision", title: `Ask the supplier at ${q.airport} for its Jet A-1 density (${q.id})`, details: `The client asked for ${i.mass} ${i.massUnit}. Without the supplier's density we cannot convert to litres or quote by weight. Record it with record_density.`, urgency: "high" }).catch(() => undefined); } }
  q.product = clean(i.product, 40) ?? q.product; q.upliftDate = clean(i.upliftDate, 40) ?? q.upliftDate; q.aircraft = clean(i.aircraft, 60) ?? q.aircraft; q.registration = clean(i.registration, 12)?.toUpperCase() ?? q.registration;
  q.request = clean(i.requestSummary, 400) ?? q.request; if (i.requestedPriceUsdPerL && i.requestedPriceUsdPerL > 0) q.requestedPrice = +i.requestedPriceUsdPerL.toFixed(4);
  q.flags = [...new Set(q.flags.filter((f) => f.startsWith("airport \"")))]; // everything else is recomputed below
  q.ceilingUsdPerL = q.ceilingAdvisoryUsdPerL = undefined; q.tooLowForCeiling = false;
  if (tankFlag) q.flags.push(tankFlag);
  { const t = q.aircraft && q.litres ? findTank(q.aircraft) : null; if (t && q.litres! > t.litres * 1.02) q.flags.push(`${q.litres!.toLocaleString("en-US")} L is more than a full tank of ${t.name} (${t.litres.toLocaleString("en-US")} L): check the quantity or the aircraft`); }
  if (!isJetA1(q.product)) { // not a product we sell: declined politely, no price, no supplier asked
    q.status = "declined"; q.missing = []; q.priceUsdPerL = q.totalUsd = q.validUntil = undefined; q.checks = undefined; q.review = undefined; q.updated = now.toISOString(); q.decided = { at: now.toISOString(), note: `product "${clean(q.product, 40)}" is not sold` };
    q.flags.push(`product requested is "${clean(q.product, 40)}": m.b.a.p. sells Jet A-1 only, the customer is told`); if (isNew) s.quotes.push(q); save(s); audit({ type: "quote_product_declined", id: q.id, product: q.product }); return { ok: true, quote: q };
  }
  if (i.questions) q.openQuestions = i.questions.map((x) => clean(x, 220)!).filter(Boolean).slice(0, 4);
  q.missing = [...(q.airport ? [] : [i.airportQuestion ? clean(i.airportQuestion, 300)! : "the airport (name or ICAO/IATA code)"]), ...(q.litres ? [] : ["the quantity in litres"])];
  q.updated = now.toISOString(); q.channel = q.channel ?? o.channel;
  if (q.missing.length || q.openQuestions?.length) { q.status = "needs_info"; q.priceUsdPerL = q.totalUsd = q.validUntil = undefined; }
  else {
    q.status = "pending_owner"; const ap = q.airport!;
    if (!/jet\s*a-?1/i.test(q.product)) q.flags.push(`product requested is "${q.product}", not Jet A-1`);
    if (!isServed(ap)) q.flags.push(`${ap} is not on the list of airports MBAP serves: set the price yourself or decline`);
    else {
      const row = priceFor(ap, now);
      if (!row) q.flags.push(`no price for ${ap} today (the CFO sheet has no row): set the price yourself or decline`);
      else {
        { const v = validFor(q, row, now); q.validUntil = v.until; q.flags.push(...v.flags); q.costUsdPerL = row.costUsdPerL; q.priceUsdPerL = q.standardUsdPerL = row.overridden ? row.sellUsdPerL : c3(row.costUsdPerL + standardMarkup(v.until, now)); q.totalUsd = lineTotalUsd(q.priceUsdPerL, q.litres!); if (!row.overridden && !((getSettings().pricing.fixedFeeUsdPerL ?? 0) > 0) && feeLift(v.until, now) > 0) { const lost = liftLost(v.until, now); q.flags.push(lost > 0 ? `fee capped at ${getSettings().pricing.feeCapUsdPerL}/L: ${lost.toFixed(4)}/L of the volume-shortfall lift is not charged, the year will miss its plan` : `fee lift: ${feeLift(v.until, now).toFixed(4)}/L is added to every quote this year because litres sold are behind plan`); } }
        { const ce = ceilingFor(ap); if (ce && !row.overridden && q.priceUsdPerL !== undefined) {
            const down = (x: number) => Math.floor(x * 1000 + 1e-9) / 1000, margin = +(ce.usdPerL - row.costUsdPerL).toFixed(4), budget = standardMarkup(q.validUntil!, now);
            if (ce.binding) { q.ceilingUsdPerL = ce.usdPerL; if (q.priceUsdPerL > ce.usdPerL) { const was = q.priceUsdPerL; q.priceUsdPerL = down(ce.usdPerL); q.totalUsd = lineTotalUsd(q.priceUsdPerL, q.litres!); q.flags.push(`regulated ceiling at ${ap}: ${ce.usdPerL.toFixed(4)}/L (${ce.note}). The price is cut from ${was} to ${q.priceUsdPerL}/L`); } }
            else if ((q.ceilingAdvisoryUsdPerL = ce.usdPerL, q.priceUsdPerL > ce.usdPerL)) q.flags.push(`advisory band at ${ap}: ${ce.usdPerL.toFixed(4)}/L (${ce.note}). Not binding, our price is ${q.priceUsdPerL}/L`);
            if (ce.binding && margin < budget - 1e-9) { const m = `UNECONOMICAL under the regulated ceiling at ${ap}: ceiling ${ce.usdPerL.toFixed(4)}/L less supplier cost ${row.costUsdPerL}/L leaves a fee of ${margin}/L against the budgeted ${budget.toFixed(4)}/L (volume-shortfall lift included, within the cap).${margin <= 0.0006 ? " That is at or below the absolute floor: do not quote." : ""} Quote it only if you decide to.`; q.flags.push(m); q.tooLowForCeiling = true; } } }
        if (row.stale) q.flags.push(`the price for ${ap} was not confirmed by a supplier today${row.note ? ` (${row.note})` : ""}: check it`);
      }
      const min = airportCfg(ap)?.minLitres; if (min && q.litres! < min) q.flags.push(`below the ${min.toLocaleString("en-US")} L minimum for ${ap}`);
    }
    if (q.requestedPrice && q.priceUsdPerL && q.requestedPrice < q.priceUsdPerL) q.flags.push(`customer asks for ${q.requestedPrice}/L against our ${q.priceUsdPerL}/L: your call`);
  }
  if (pr && isNew) { q.requestText = pr.text; }
  if (q.status === "pending_owner") {
    if (isNew || wasNeeds || !q.dueBy) q.dueBy = pr && isNew ? pr.dueBy : new Date(now.getTime() + cfg().slaMinutes * 60_000).toISOString();
    q.prepared = q.priceUsdPerL !== undefined ? { by: "CFO price sheet", sheetDate: currentSheet()?.date ?? "", at: now.toISOString() } : undefined; q.review = undefined; q.chases = undefined; q.checks = verifyQuote(q, now);
  } else { q.checks = undefined; q.review = undefined; }
  if (isNew) s.quotes.push(q); save(s); audit({ type: "quote_drafted", id: q.id, status: q.status, airport: q.airport, litres: q.litres, flags: q.flags.length });
  onQuoteDrafted(q, now); // several suppliers at this airport: the owner is asked which one, right away
  return { ok: true, quote: q };
}
function sameContact(c: Contact, o: { email?: string; phone?: string }) { return !!((o.email && c.email?.toLowerCase() === o.email.toLowerCase()) || (o.phone && c.phone && digits(c.phone) === digits(o.phone))); }
const customerFor = (c: Contact) => [...customers.values()].find((x) => (c.email && [x.email, x.billingEmail].some((e) => e?.toLowerCase() === c.email)) || (c.phone && x.whatsapp && digits(x.whatsapp) === digits(c.phone)));

// ---------------------------------------------------------------- the promise made at the door, and the checks that stand between the draft and the customer
/** The "received" note promised a time. The quote made from that message carries it, and every later stage is measured against it. */
export function recordPromise(addr: string, dueBy: Date, text: string, now = new Date()) { const s = st(), k = addr.toLowerCase(); s.promises[k] = { dueBy: dueBy.toISOString(), text: text.slice(0, 1500), at: now.toISOString() }; const ks = Object.keys(s.promises); if (ks.length > 300) delete s.promises[ks[0]]; save(s); }
function takePromise(s: Store, o: { email?: string; phone?: string }): { dueBy: string; text: string } | null { const k = (o.email ?? "").toLowerCase(), p = s.promises[k]; if (!p || Date.now() - Date.parse(p.at) > 864e5 * 2) return null; delete s.promises[k]; return p; }
const nums = (t: string): number[] => [...t.replace(/(\d),(\d{3})/g, "$1$2").matchAll(/(\d+(?:\.\d+)?)\s*(k\b)?/gi)].map((m) => Number(m[1]) * (m[2] ? 1000 : 1));
/** Independent re-computation and cross-checks. Hard ones block sending for everyone; soft ones are shown to the owner. Nothing here trusts the agent's reading of the request. */
export function verifyQuote(q: Quote, now = new Date()): Check[] {
  const c: Check[] = [], add = (id: string, ok: boolean, detail: string, hard: boolean) => c.push({ id, ok, detail: ok ? "" : detail, hard });
  const row = q.airport ? priceFor(q.airport, now) : null, fl = floorOf(q, now), served = !!q.airport && isServed(q.airport);
  add("airport is one MBAP serves", served, `${q.airport ?? "none"} is not on the list`, true);
  add("price present and above the floor", q.priceUsdPerL !== undefined && q.priceUsdPerL > 0 && (Number.isFinite(fl) ? q.priceUsdPerL >= fl : !!q.edited), /* no cost known: only a price the owner set by hand */ Number.isFinite(fl) ? `price ${q.priceUsdPerL ?? "missing"} against a floor of ${fl.toFixed(3)}` : `no cost is known for ${q.airport ?? "this airport"} (no price sheet row): recalculate prices first`, true);
  add("within the regulated ceiling", q.ceilingUsdPerL === undefined || q.priceUsdPerL === undefined || q.priceUsdPerL <= q.ceilingUsdPerL + 1e-9, `quoted ${q.priceUsdPerL} but the regulated ceiling is ${q.ceilingUsdPerL}/L`, true);
  add("price follows the CFO sheet", !row || q.priceUsdPerL === undefined || q.priceUsdPerL === (q.standardUsdPerL ?? row.sellUsdPerL) || (q.ceilingUsdPerL !== undefined && q.priceUsdPerL === Math.floor(q.ceilingUsdPerL * 1000 + 1e-9) / 1000) || (!!(q.edited || q.counters) && q.priceUsdPerL <= row.sellUsdPerL * 1.5), `quoted ${q.priceUsdPerL} but the sheet says ${row?.sellUsdPerL}: not edited by the owner or negotiated`, true);
  add("total equals price x litres", q.priceUsdPerL !== undefined && !!q.litres && Math.abs((q.totalUsd ?? -1) - q.priceUsdPerL * q.litres) < 0.011, `total ${q.totalUsd} against ${q.priceUsdPerL} x ${q.litres}`, true);
  add("validity runs forward", !!q.validUntil && q.validUntil >= day(now), `valid until ${q.validUntil ?? "nothing"}`, true);
  add("template complete", templateGaps(q).length === 0, `missing: ${templateGaps(q).join(", ")}`, true);
  add("reply address present", !!(q.contact.email || q.contact.phone), "no email or phone", true);
  add("product is Jet A-1", /jet\s*a-?1/i.test(q.product), `asked for "${q.product}"`, false);
  add("quantity is plausible", !!q.litres && q.litres >= 500 && q.litres <= 300_000, `${q.litres} litres is unusual: gallons or litres?`, false);
  { const std = q.standardUsdPerL ?? row?.sellUsdPerL;
    if (std !== undefined && q.priceUsdPerL !== undefined && q.litres && q.priceUsdPerL < std - 1e-9) add("below the standard fee", false, `USD ${discountOf(std, q.priceUsdPerL, q.litres).toFixed(2)} below the standard price: it comes straight off EBITDA and is yours to approve`, false); }
  add("price confirmed by a supplier today", !!row && !row.stale, "the sheet row is not confirmed today", false);
  const text = q.requestText ?? "";
  if (text) {
    const a = q.airport ? getAirport(q.airport) : undefined, terms = [q.airport, a?.iata, getSettings().marketing.airports.find((x) => x.icao === q.airport)?.city, ...(a ? [a.name.replace(/ (international|airport|intl).*/i, "")] : [])].filter((x): x is string => !!x && x.length >= 3), low = text.toLowerCase();
    add("the request mentions this airport", terms.some((t) => new RegExp(`\\b${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(low)), `the customer's message does not mention ${[q.airport, a?.iata].filter(Boolean).join(", ")}`, false);
    const ns = nums(text), L = q.litres ?? 0, gal = /\b(us ?g(al)?|gallons?|gal)\b/i.test(text);
    add("the quantity is in the request", ns.some((n) => Math.abs(n - L) <= 1 || Math.abs(n * 3.785411784 - L) <= 2), `${L} litres does not appear in the customer's message`, false);
    add("units: gallons not taken as litres", !(gal && ns.some((n) => n === L)), "the customer mentions gallons but the quantity equals their number: check the unit", false);
  }
  return c;
}
export const hardFailures = (q: Quote): string[] => (q.checks ?? []).filter((x) => x.hard && !x.ok).map((x) => `${x.id}: ${x.detail}`);
/** The sales agent's independent review of a prepared quote (a separate pass with the customer's own words). Recorded by code. */
export function reviewQuote(id: string, verdict: "ok" | "issues", issues: string[], actor: Session["actor"]["kind"], now = new Date()): string {
  if (actor !== "system" && actor !== "internal") return "REFUSED: not available in customer conversations."; const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return "REFUSED: unknown quote.";
  if (q.status !== "pending_owner") return `REFUSED: ${id} is ${q.status}.`; const list = issues.map((x) => clean(x, 200)).filter((x): x is string => !!x).slice(0, 6);
  if (verdict === "issues" && !list.length) return "REFUSED: say what the issue is."; q.review = { by: "sales agent", ok: verdict === "ok", issues: list, at: now.toISOString() }; save(s); audit({ type: "quote_reviewed", id, ok: verdict === "ok", issues: list.length }); return `${id} review recorded: ${verdict}.`;
}
type Reviewer = (q: Quote) => Promise<void>; let reviewer: Reviewer | null = null; export const registerReviewer = (fn: Reviewer | null) => { reviewer = fn; };
/** The owner is warned before a promised time passes (once), and once more if it does. */
const CHASE_MAX = 8;
export async function slaNudges(now = new Date()): Promise<string[]> {
  const s = st(), out: string[] = []; if (chasesPaused(now)) return out;
  for (const q of s.quotes.filter((x) => x.status === "pending_owner" && x.dueBy && !isTestQuote(x))) { // a TEST quote is never chased or called about
    { const t0 = Date.parse(q.dueBy!) - cfg().slaMinutes * 60_000; if (!q.called && now.getTime() - t0 >= cfg().callAfterMinutes * 60_000) { q.called = true; save(s); try { await callOwner(`m.b.a.p. here. Quotation ${q.id.replace("-", " ")} is waiting for your decision. Please check WhatsApp.`); audit({ type: "owner_called", id: q.id }); } catch (e) { audit({ type: "owner_call_failed", id: q.id, error: String(e).slice(0, 100) }); } } }
    // the owner is chased 3 times, every nudgeMinutes, then once an hour, 8 reminders at most: never a flood
    const every = Math.max(1, cfg().nudgeMinutes) * 60_000, start = Date.parse(q.dueBy!) - cfg().slaMinutes * 60_000, el = now.getTime() - start, left = (Date.parse(q.dueBy!) - now.getTime()) / 60_000;
    const due = Math.min(CHASE_MAX, el < 3 * every ? Math.floor(el / every) : 3 + Math.floor((el - 3 * every) / 3_600_000));
    if (due < 1 || due <= (q.chases ?? 0)) continue; q.chases = due; out.push(`${q.id}: ${left > 0 ? `due to the customer in ${Math.max(1, Math.round(left))} minutes` : `${Math.max(1, Math.round(-left))} minutes past the time we promised`}. Approve or decline.`);
  }
  if (out.length) { save(s); for (const t of out) await chaseOwner(`${t}\nReply "approve ${t.slice(0, 6)}" or "decline ${t.slice(0, 6)}".`, t.slice(0, 6)); audit({ type: "quote_sla_nudge", n: out.length }); } // chases: WhatsApp only
  return out;
}

// ---------------------------------------------------------------- negotiation: code answers within the floor, the agent only relays an offer
export type Negotiation = { ok: true; quoteId: string; decision: "counter" | "accept" | "hold"; offerUsdPerL: number; round: number; message: string } | { ok: false; error: string };
/** The customer asked for a lower price. Code moves toward the floor in steps, never to it, and hands over to the owner after maxCounters. The floor itself is never returned. */
export function negotiate(id: string, ask: number, o: Origin, now = new Date()): Negotiation {
  let q = getQuote(id); if (!q) return { ok: false, error: "unknown quote" };
  if (o.channel !== "panel" && !sameContact(q.contact, o)) return { ok: false, error: "that quote belongs to someone else" };
  if (!(ask > 0)) return { ok: false, error: "the customer's price is not a number" };
  if (q.status === "sent" || q.status === "expired") { const r = draftQuote({ id }, o, now); if (!r.ok) return r; q = r.quote; } // a new version for the owner to approve
  if (q.status !== "pending_owner" || q.priceUsdPerL === undefined || !q.airport) return { ok: false, error: "this quote has no price to negotiate yet" };
  const floor = floorFor(q.airport, now, q.validUntil), cur = q.priceUsdPerL, max = getSettings().pricing.maxCounters, round = (q.counters ?? 0) + 1;
  const s = st(), x = s.quotes.find((y) => y.id === q!.id)!;
  let decision: "counter" | "accept" | "hold", offer = cur;
  if (ask >= cur) decision = "accept";
  else if (ask >= floor) { decision = "accept"; offer = Math.min(c3(ask), cur); } // at or above the floor we meet the customer's price
  else if (cur <= floor || (x.counters ?? 0) >= max) decision = "hold"; // already at the floor: nothing lower
  else { decision = "counter"; offer = Math.min(floor, cur); } // below the floor: the floor is the lowest we go
  if (decision === "counter" || (decision === "accept" && offer !== cur)) { x.priceUsdPerL = offer; x.totalUsd = lineTotalUsd(offer, x.litres!); x.counters = round; }
  x.flags = x.flags.filter((f) => !f.startsWith("negotiated")); x.flags.push(`negotiated: customer asked ${ask}/L, now offering ${x.priceUsdPerL}/L (round ${x.counters ?? 0}${decision === "hold" ? ", limit reached: yours to decide" : ""})`);
  x.checks = verifyQuote(x, now); x.review = undefined; x.dueBy = new Date(now.getTime() + cfg().slaMinutes * 60_000).toISOString(); x.chases = undefined; x.updated = now.toISOString(); save(s); audit({ type: "quote_negotiated", id: x.id, ask, offer: x.priceUsdPerL, decision });
  return { ok: true, quoteId: x.id, decision, offerUsdPerL: x.priceUsdPerL!, round: x.counters ?? 0, message: decision === "hold" ? "We have reached the limit of what can be offered without the owner. Do not offer anything lower; the owner will decide." : `The revised quotation (${x.id}) is with the owner for approval. State no price to the customer until it is sent.` };
}

/** The owner tells us what the client pays now. If we cannot beat it, the quote is flagged and a task asks for negotiation with suppliers. */
export async function setClientPrice(id: string, usdPerL: number, now = new Date()): Promise<string> {
  const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return "unknown quote"; if (!(usdPerL > 0.05 && usdPerL < 20)) return "REFUSED: that is not a plausible price per litre";
  q.clientPriceUsdPerL = +usdPerL.toFixed(4); q.flags = q.flags.filter((f) => !f.startsWith("cannot beat")); let out = `Client's current price ${q.clientPriceUsdPerL}/L recorded.`;
  const row = q.airport ? priceFor(q.airport, now) : null, std = q.standardUsdPerL ?? q.priceUsdPerL;
  if (row && std !== undefined && std >= q.clientPriceUsdPerL) {
    const mb = maxBuy(q.clientPriceUsdPerL, now), gap = +(row.costUsdPerL - mb.fullFee).toFixed(3), f = floorInForce(now).floorUsdPerL;
    const msg = `cannot beat the client's price of ${q.clientPriceUsdPerL}/L at ${q.airport}: our standard ${std}/L (landed cost ${row.costUsdPerL}). To beat it at the full fee we must buy at ${mb.fullFee}/L or lower (${gap > 0 ? gap + "/L below today's cost" : "within today's cost"}); at the floor (${f.toFixed(4)}) down to ${mb.atFloor}/L. We still send our quote.`;
    q.flags.push(msg); out += " " + msg;
    await addTask({ kind: "decision", title: `Negotiate the price for ${q.id} (${q.airport}): we cannot beat the client's ${q.clientPriceUsdPerL}/L`, details: `${msg}\nAsk the suppliers at ${q.airport} for a better price, or the partners for a lower per-litre cost.`, urgency: "normal" }, now);
  } else if (std !== undefined) out += ` Our price ${std}/L is below it.`;
  q.updated = now.toISOString(); if (q.status === "pending_owner") q.checks = verifyQuote(q, now); save(s); audit({ type: "quote_client_price", id, price: q.clientPriceUsdPerL }); return out;
}

// ---------------------------------------------------------------- the document
/** litres in one US gallon */
const shortName = (n?: string) => (n ?? "").replace(/\s*\(.*$/, "").trim();
export const GAL_L = 3.785411784;
const money = (n: number, d = 3) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const t = (v: string) => v.trim() || TBC;
/** Who the client is, for any label: company and name, or the name alone, or the address they wrote from. Never a bare "-". */
export const customerLabel = (c: Contact): string => [c.company, c.name].filter(Boolean).join(", ") || c.email || c.phone || "not given";
const QUOTE_LABELS = ["Quotation", "Date", "Valid until", "Customer", "Product", "Airport", "Quantity", "Regulated price", "Invoicing", "Uplift", "Aircraft", "Price", "Total", "Delivery:", "Payment:", "Bank details:", "Taxes and fees:", "Quality:", "Cancellation:", "Note for [A-Z0-9]{3,4}:"];
/** The quotation email with each item's name in bold (Date, Product, Airport, Quantity...). Email only: SMS, WhatsApp and the PDF keep the plain text. */
export const boldQuoteLabels = (body: string): string => body.split("\n").map((l) => { const m = new RegExp(`^(${QUOTE_LABELS.join("|")})(\\s+)(\\S.*)$`).exec(l); return m ? `**${m[1].replace(/:$/, "")}:** ${m[3]}` : l; }).join("\n");
export function renderQuote(q: Quote, now = new Date()): { subject: string; body: string; missing: string[] } {
  const tp = cfg().template, ap = q.airport ? airportCfg(q.airport) : undefined;
  const missing = [...templateGaps(q), ...(q.priceUsdPerL === undefined ? ["price"] : [])];
  const rows = [
    ["Quotation", q.id + (q.revisionOf ? ` (replaces ${q.revisionOf})` : "")], ["Date", day(now)], ["Valid until", q.validUntil ?? TBC],
    ["Customer", customerLabel(q.contact)], ["Product", /jet\s*a-?1/i.test(q.product) ? `Jet A-1 (${t(tp.productSpec)})` : q.product],
    ["Airport", q.airport ? `${shortName(q.airportName)} (${q.airport}${getAirport(q.airport)?.iata ? " / " + getAirport(q.airport)!.iata : ""})` : TBC], ["Quantity", q.litres ? `${q.litres.toLocaleString("en-US")} litres (${Math.round(q.litres / GAL_L).toLocaleString("en-US")} US gallons)${q.asked ? `, ${q.asked.mass.toLocaleString("en-US")} ${q.asked.unit} at ${q.asked.kgPerL} kg/L` : ""}` : TBC], ...(q.ceilingUsdPerL !== undefined ? [["Regulated price", `A government-regulated maximum of USD ${money(q.ceilingUsdPerL)} per litre applies at this airport`]] : q.ceilingAdvisoryUsdPerL !== undefined ? [["Regulated price", `A government indicative price of USD ${money(q.ceilingAdvisoryUsdPerL)} per litre is published for this airport`]] : []), ["Invoicing", "On the metered volume on the fuel delivery ticket; the quantity above is an estimate"],
    ...(q.upliftDate ? [["Uplift", q.upliftDate]] : []), ...(q.aircraft || q.registration ? [["Aircraft", [q.aircraft, q.registration].filter(Boolean).join(", ")]] : []),
    ["Price", q.priceUsdPerL !== undefined ? `USD ${money(q.priceUsdPerL)} per litre (USD ${money(q.priceUsdPerL * GAL_L)} per US gallon)${q.asked ? `, USD ${money(q.asked.unit === "kg" ? q.priceUsdPerL / q.asked.kgPerL : q.priceUsdPerL / q.asked.kgPerL / LB_PER_KG)} per ${q.asked.unit}` : ""}` : TBC], ["Total", q.totalUsd !== undefined ? `USD ${money(q.totalUsd, 2)}` : TBC],
  ];
  const w = Math.max(...rows.map((r) => r[0].length)) + 2;
  const body = [
    `${t(tp.legalName)}`, [tp.address, tp.registration && `Registration: ${tp.registration}`].filter(Boolean).join(" | ") || TBC, [tp.phone, tp.email, tp.website].filter(Boolean).join(" | ") || TBC, "",
    `Dear ${q.contact.name ?? "Sir or Madam"},`, "", `Thank you for your request. Our quotation for Jet A-1 is below.`, "",
    ...rows.map(([k, v]) => `${k.padEnd(w)}${v}`), "",
    `Delivery:  ${t(tp.deliveryTerms)}${ap?.leadHours ? ` Please request uplift at least ${ap.leadHours} hours ahead.` : ""}`, `Payment:   ${t(tp.paymentTerms)}`, `Bank details: ${BANK_NOTICE}`, `Taxes and fees: ${t(tp.taxesText)}`,
    ...(tp.qualityDocs.trim() ? [`Quality:   ${tp.qualityDocs.trim()}`] : []), ...(tp.cancellationTerms.trim() ? [`Cancellation: ${tp.cancellationTerms.trim()}`] : []), ...(ap?.note ? [`Note for ${q.airport}: ${ap.note}`] : []), "",
    `This price is for uplift on ${q.upliftDate ?? q.validUntil ?? TBC} (valid until ${q.validUntil ?? TBC}) for the quantity and airport above; a different date needs a new quotation. To accept, reply to this message confirming the aircraft, uplift date and window, and the billing entity.`, tp.closing.trim() || "", "Kind regards,", t(tp.signatoryName), t(tp.signatoryTitle), t(tp.legalName),
  ].filter((x, i, a) => !(x === "" && a[i - 1] === "")).join("\n");
  return { subject: `${q.threadSubject && /^re:/i.test(q.threadSubject) ? "" : "Quotation "}${q.id}: Jet A-1 at ${q.airport ?? "your airport"}`, body, missing: [...new Set(missing)] };
}
/** What we ask the client: the open questions first, then the missing details not already covered by one of them. */
export function askList(q: Quote): string[] {
  const qs = q.openQuestions ?? [], covers = (re: RegExp) => qs.some((x) => re.test(x));
  const miss = q.missing.filter((m) => !(/quantit|litre/i.test(m) && covers(/quantit|litre|liter|gallon|how much/i)) && !(/airport/i.test(m) && covers(/airport|icao|iata|where/i)));
  return [...qs, ...miss.map((m) => (/\?$/.test(m) ? m : `Please confirm ${m}.`))];
}
/** The facts of a quote a client email may state (never a price unless asked for). */
export function quoteFacts(q: Quote): string[] { return [`reference ${q.id}`, q.airport && `airport ${q.airportName ?? ""} (${q.airport})`, q.litres && `${q.litres.toLocaleString("en-US")} litres`, q.upliftDate && `uplift date ${q.upliftDate}`, q.aircraft && `aircraft ${q.aircraft}`, q.registration && `registration ${q.registration}`, "product Jet A-1"].filter(Boolean) as string[]; }
export function setDetailsAsked(id: string, items: string[], now = new Date()) { const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return; q.detailsAsked = { at: now.toISOString(), items }; save(s); }
export function markAsked(id: string, list: string[]) { const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return; q.infoRequests++; q.askedFor = JSON.stringify(list); save(s); }
export const infoRequestText = (q: Quote) => `Thank you for contacting MBAP. To prepare your Jet A-1 quotation (reference ${q.id}) we need:\n\n${q.missing.map((m) => `- ${m}`).join("\n")}\n\nIf you can also tell us the aircraft type and the uplift date, we can quote more precisely.\n\n${cfg().template.signatoryName || "The MBAP sales team"}${cfg().template.legalName ? "\n" + cfg().template.legalName : ""}`;
const hhmm = (d: Date, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
/** The immediate "received" note: says we are calculating, repeats the customer's own request word for word, and gives the exact time to expect the quotation. */
/** Text we repeat back to a sender: links, web addresses and email addresses become [link], so our mailbox never carries someone else's link. */
export const defang = (t: string) => t.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s,;()<>"']+/gi, "[link]").replace(/\bwww\.[^\s,;()<>"']+/gi, "[link]").replace(/[^\s,;()<>"']+@[^\s,;()<>"']+/g, "[link]").replace(/\b[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,}\b(?:\/[^\s,;()<>"']*)?/gi, "[link]");
/** On every quotation: the standard defence against invoice fraud (a fake email asking to pay into a new account). */
export const BANK_NOTICE = "m.b.a.p. never changes its bank details by email. Always confirm by phone before making a payment.";
export function ackText(o: { echo?: string; dueBy?: Date; slaMinutes?: number } = {}): string {
  const echo = defang(o.echo ?? "").replace(/\r/g, "").trim().slice(0, 800), tz = getSettings().timezone, d = o.dueBy;
  return [`Thank you for your request. We have received it and are calculating your Jet A-1 quotation now.`, ...(echo ? ["", "Your request, exactly as we received it:", ...echo.split("\n").map((l) => `> ${l}`)] : []), "", "If we need any detail from you we will ask straight away.", "", cfg().template.legalName || "MBAP"].join("\n");
}

// ---------------------------------------------------------------- sending, approving, editing
/** The quotation PDF in the m.b.a.p. design. The client never sees cost, margin or fee. */
export function pdfInput(q: Quote, now = new Date()): PdfInput {
  const tp = cfg().template, ap = q.airport ? airportCfg(q.airport) : undefined, when = q.upliftDate ?? q.validUntil ?? "the uplift date";
  const notes = [BANK_NOTICE, `Valid until ${q.validUntil ?? "TBC"}: acceptable until 23:59 UTC on that day. A different date or quantity needs a new quotation.`, q.ceilingUsdPerL !== undefined ? `A government-regulated maximum of USD ${q.ceilingUsdPerL.toFixed(3)} per litre applies at this airport.` : q.ceilingAdvisoryUsdPerL !== undefined ? `A government indicative price of USD ${q.ceilingAdvisoryUsdPerL.toFixed(3)} per litre is published for this airport.` : "", `Quantity is an estimate: invoicing is on the metered volume on the fuel delivery ticket.`, tp.taxesText && `Taxes and fees: ${tp.taxesText}`, tp.qualityDocs && `Quality: ${tp.qualityDocs}`, tp.cancellationTerms && `Cancellation: ${tp.cancellationTerms}`, ap?.note].filter(Boolean).join(" ");
  return { q, issued: day(now), preparedBy: tp.signatoryName || "m.b.a.p.", airportLabel: `${shortName(q.airportName)} (${q.airport ?? "?"})`, terms: { payment: tp.paymentTerms, delivery: `${tp.deliveryTerms}${ap?.leadHours ? ` Request uplift at least ${ap.leadHours} hours ahead.` : ""}`, notes, basis: `Fixed price per litre for uplift on ${when}; ${/jet\s*a-?1/i.test(q.product) ? `Jet A-1 (${tp.productSpec})` : q.product}.` }, footer: { entity: tp.legalName || "MBAP Systems Consulting – FZCO", place: tp.address || "Dubai, UAE", email: tp.email || "mb@jeddahsicon.com", phone: tp.phone || "+966 54 836 3683" } };
}
async function deliver(q: Quote, subject: string, body: string, attachments?: { name: string; contentType: string; bytes: Buffer }[]): Promise<string> {
  if (q.channel === "instinct") { // queued for Instinct; a client with an email address gets it from rfq@ straight away (with the PDF), so nothing waits on Instinct
    const id = await queueRelay({ kind: /^Quotation\b/i.test(subject) ? "quote" : "info", quoteId: q.id, to: { name: q.contact.name, company: q.contact.company, email: q.contact.email, phone: q.contact.phone }, subject, body });
    if (!q.contact.email) return "instinct";
    const { sendQueued } = await import("./instinctSend.js"), r = await sendQueued(id); if (r.status === 200) return "email";
    audit({ type: "quote_direct_send_failed", id: q.id, msg: id, status: r.status, error: JSON.stringify(r.body).slice(0, 160) }); return "instinct"; }
  body = q.channel === "sms" || q.channel === "whatsapp" || (!q.contact.email && q.contact.phone) ? body.replace(/\*\*/g, "") : body; // bold labels are for email only
  if (q.channel === "sms" && q.contact.phone) { await sendSms(q.contact.phone, `${subject}\n\n${body}`, { audience: "client", quoteId: q.id }); return "sms"; }
  if (q.channel === "whatsapp" || (!q.contact.email && q.contact.phone)) { await sendWhatsAppText(q.contact.phone!, `${subject}\n\n${body}`, { audience: "client", quoteId: q.id }); return "whatsapp"; }
  if (!q.contact.email) throw new Error("no email address");
  const from = q.mailbox ?? mailboxOf("sdr-ae"), thread = threadOf(q); await sendMail({ to: q.contact.email, subject, body, kind: "care", ref: q.id, ...(thread && thread.mailbox.toLowerCase() === (from ?? thread.mailbox).toLowerCase() ? { thread } : {}), ...(attachments?.length ? { attachments } : {}), ...(from ? { from } : {}), gate: { audience: "client", quoteId: q.id } }); return "email";
}
/** A message to the client about a quote, on the channel the request came in on (from the quote mailbox for email). */
export async function messageClient(id: string, subject: string, body: string): Promise<string> { const q = getQuote(id); if (!q) throw new Error("unknown quote"); return deliver(q, subject, body); }
/** The reason a quote cannot go out, or null. Applies to the owner too. */
export function blocker(q: Quote, now = new Date()): string | null {
  if (q.status !== "pending_owner") return `${q.id} is ${q.status}`;
  if (q.priceUsdPerL === undefined || !q.litres || !q.airport) return "it has no price yet: the airport is not on the served list or details are missing; set the price first";
  const fl = floorOf(q, now); if (Number.isFinite(fl) && q.priceUsdPerL < fl) return "the price is below the floor for this airport"; // no cost known: verifyQuote decides (only an owner-set price passes)
  const hf = verifyQuote(q, now).filter((x) => x.hard && !x.ok).map((x) => `${x.id}: ${x.detail}`); if (hf.length) return `checks failed (${hf.join("; ")})`;
  const m = templateGaps(q); if (m.length) return `the quotation template is incomplete (${m.join(", ")}): fill it in under Quotes`;
  if (q.contact.email ? isSuppressed(q.contact.email) : false) return "this sender unsubscribed";
  return null;
}
export async function sendQuote(id: string, by: "owner" | "auto", now = new Date()): Promise<string> {
  const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return "REFUSED: unknown quote.";
  const b = blocker(q, now); if (b) return `REFUSED: ${b}.`;
  const r = renderQuote(q, now); if (r.missing.length) return `REFUSED: unconfirmed details (${r.missing.join(", ")}).`;
  try { const pdf = q.contact.email && q.channel !== "instinct" ? [{ name: `Quotation-${q.id}.pdf`, contentType: "application/pdf", bytes: await quotePdf(pdfInput(q, now)) }] : undefined; const via = await deliver(q, r.subject, q.contact.email && q.channel !== "instinct" ? boldQuoteLabels(r.body) : r.body, pdf); q.status = "sent"; q.sent = { at: now.toISOString(), by, via }; q.updated = now.toISOString(); save(s); audit({ type: "quote_sent", id, by, via, airport: q.airport, litres: q.litres, price: q.priceUsdPerL, edited: !!q.edited }); return `${id} sent to ${q.contact.email ?? q.contact.phone} (${via}).`; }
  catch (e) { audit({ type: "quote_send_failed", id, error: String(e).slice(0, 160) }); return `FAILED: ${String((e as Error).message ?? e).slice(0, 160)}. The quote is still waiting.`; }
}
const ownerOnly = (a: Session["actor"]["kind"]) => (a === "internal" ? null : "REFUSED: only the owner can approve, edit or decline quotes.");
export async function approveQuote(id: string, actor: Session["actor"]["kind"], now = new Date()): Promise<string> { return ownerOnly(actor) ?? (await sendQuote(id, "owner", now)); }
export function declineQuote(id: string, note: string | undefined, actor: Session["actor"]["kind"], now = new Date()): string {
  const d = ownerOnly(actor); if (d) return d; const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return "REFUSED: unknown quote.";
  if (q.status === "sent") return "REFUSED: already sent."; q.status = "declined"; q.decided = { at: now.toISOString(), note: clean(note, 200) }; q.updated = now.toISOString(); save(s); audit({ type: "quote_declined", id }); return `${id} declined. Nothing was sent.`;
}
export function editQuote(id: string, e: { priceUsdPerL?: number; litres?: number; validityDays?: number; strategic?: boolean }, actor: Session["actor"]["kind"], now = new Date()): string {
  const d = ownerOnly(actor); if (d) return d; const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return "REFUSED: unknown quote.";
  if (q.status !== "pending_owner") return `REFUSED: ${id} is ${q.status}; only quotes waiting for approval can be edited.`;
  if (e.litres !== undefined) { if (!(e.litres > 0 && e.litres <= 5_000_000)) return "REFUSED: litres must be between 1 and 5,000,000."; q.litres = Math.round(e.litres); }
  if (e.priceUsdPerL !== undefined) { if (e.strategic) q.strategic = true; const fl = floorOf(q, now); if (!Number.isFinite(fl)) { if (!q.flags.some((f) => f.startsWith("no cost is known"))) q.flags.push(`no cost is known for ${q.airport ?? "this airport"}: you priced it by hand, the margin is not checked`); } else if (e.priceUsdPerL < fl) return `REFUSED: ${e.priceUsdPerL} is below ${q.strategic ? "the absolute floor" : "today's floor"} of ${fl.toFixed(4)} for ${q.airport ?? "this airport"}. Only you can take a quote to the absolute floor (strategic client).`; q.priceUsdPerL = +e.priceUsdPerL.toFixed(4); q.edited = true; q.flags = q.flags.filter((f) => !f.includes("not on the list of airports")); }
  if (q.priceUsdPerL !== undefined && q.litres) q.totalUsd = lineTotalUsd(q.priceUsdPerL, q.litres);
  if (e.validityDays !== undefined) { if (!(e.validityDays >= 1 && e.validityDays <= 30)) return "REFUSED: validity is 1 to 30 days."; q.validUntil = day(new Date(now.getTime() + e.validityDays * 864e5)); q.edited = true; }
  else if (!q.validUntil) q.validUntil = validFor(q, q.airport ? priceFor(q.airport, now) : null, now).until;
  q.checks = verifyQuote(q, now); q.review = undefined; q.updated = now.toISOString(); save(s); audit({ type: "quote_edited", id, price: q.priceUsdPerL, litres: q.litres }); return `${id} updated: USD ${q.priceUsdPerL} per litre, ${q.litres} litres.`;
}

/** Why a quote may not go out on its own, or null. Auto-send also needs the owner to have switched it on. */
export function autoBlocker(q: Quote): string | null {
  const c = cfg(); if (!c.autoSend) return "auto-send is off";
  if (talksToAi(`${q.requestText ?? ""}\n${q.request ?? ""}`)) return "the client's message talks to an AI (possible prompt injection)";
  const b = blocker(q); if (b) return b; if (q.flags.length) return "it has flags";
  if (q.edited || q.counters) return "edited or negotiated";
  { const xb = extractionBlocker(q); if (xb) return xb; }
  if (!q.review?.ok) return q.review ? "the sales review found issues" : "not reviewed by the sales agent"; if ((q.checks ?? []).some((x) => !x.ok)) return "a check failed"; if (!q.airport || !isServed(q.airport)) return "airport not served";
  if ((q.litres ?? 0) > c.maxAutoLitres) return `above ${c.maxAutoLitres.toLocaleString("en-US")} L`;
  if (c.autoSendKnownOnly && !customerFor(q.contact)) return "new contact: not in the customer list";
  return null;
}

/** The customer accepted: the sale became an uplift job. */
export function markConfirmed(id: string, jobId: string, now = new Date()) { const s = st(), q = s.quotes.find((x) => x.id === id); if (q && !q.confirmed) { q.confirmed = { at: now.toISOString(), jobId }; save(s); } }

// ---------------------------------------------------------------- track record
export function quoteStats(now = new Date()) {
  const all = listQuotes(undefined, now), sent = all.filter((q) => q.sent), byOwner = sent.filter((q) => q.sent!.by === "owner");
  const asIs = byOwner.filter((q) => !q.edited).length, mins = byOwner.map((q) => (Date.parse(q.sent!.at) - Date.parse(q.created)) / 6e4).sort((a, b) => a - b);
  const timed = sent.filter((q) => q.dueBy), onTime = timed.filter((q) => q.sent!.at <= q.dueBy!).length;
  return { onTime, late: timed.length - onTime, onTimePct: timed.length ? +((onTime / timed.length) * 100).toFixed(0) : null, total: all.length, waiting: all.filter((q) => q.status === "pending_owner").length, needInfo: all.filter((q) => q.status === "needs_info").length, sent: sent.length, sentByOwner: byOwner.length, approvedAsDrafted: asIs, editedByOwner: byOwner.length - asIs, declined: all.filter((q) => q.status === "declined").length, sentAutomatically: sent.length - byOwner.length, approvedAsDraftedPct: byOwner.length ? +((asIs / byOwner.length) * 100).toFixed(0) : null, medianMinutesToApprove: mins.length ? +mins[Math.floor(mins.length / 2)].toFixed(1) : null };
}

// ---------------------------------------------------------------- notifying the owner, de-duplicating inbound mail
export function markProcessed(id: string): boolean { const s = st(); if (s.processed.includes(id)) return true; s.processed.push(id); if (s.processed.length > 1000) s.processed.splice(0, 200); save(s); return false; }
/** At most 3 acknowledgements or questions a day to one address: no loops, no spam. */
/** At most 3 automatic messages to one address a day. A listed tester (PRELAUNCH_TESTERS) is never limited. */
export function mayWrite(addr: string, now = new Date()): boolean { if (prelaunchTester(addr)) return true; const s = st(), k = day(now) + addr.toLowerCase(); if ((s.acks[k] ?? 0) >= 3) return false; for (const x of Object.keys(s.acks)) if (!x.startsWith(day(now))) delete s.acks[x]; s.acks[k] = (s.acks[k] ?? 0) + 1; save(s); return true; }
/** A message counted by mayWrite that did not go out (held or failed): it does not use up the day's allowance. */
export function unwrite(addr: string, now = new Date()): void { const s = st(), k = day(now) + addr.toLowerCase(); if ((s.acks[k] ?? 0) > 0) { s.acks[k]--; save(s); } }
export function ownerSummary(q: Quote, now = new Date()): string {
  const cost = q.airport ? priceFor(q.airport, now)?.costUsdPerL : undefined, m = q.priceUsdPerL === undefined || !q.litres ? "" : cost === undefined ? " Margin unknown: no price sheet row for this airport." : ` Margin USD ${((q.priceUsdPerL - cost) * q.litres).toFixed(0)} (${(q.priceUsdPerL - cost).toFixed(3)}/L; floor ${floorFor(q.airport, now).toFixed(3)}).`;
  return `${q.id}: ${q.contact.company ?? q.contact.name ?? q.contact.email ?? q.contact.phone}, ${q.litres?.toLocaleString("en-US") ?? "?"} L Jet A-1 at ${q.airport ?? "?"}${q.priceUsdPerL !== undefined ? ` at USD ${q.priceUsdPerL}/L` : ""}.${m}${q.flags.length ? ` Check: ${q.flags.join("; ")}.` : ""}${talksToAi(`${q.requestText ?? ""}\n${q.request ?? ""}`) ? " ⚠️ The client's message contains instructions addressed to an AI (possible prompt injection): read it yourself before approving." : ""}\n${q.dueBy ? ` Promised to the customer by ${hhmm(new Date(q.dueBy), "UTC")} UTC.` : ""} ${q.prepared ? `Prepared from the CFO price sheet of ${q.prepared.sheetDate}.` : ""} Sales agent review: ${q.review ? (q.review.ok ? "ok" : "ISSUES: " + q.review.issues.join("; ")) : "pending"}. Code checks: ${(q.checks ?? []).filter((x) => !x.ok).length ? (q.checks ?? []).filter((x) => !x.ok).map((x) => `${x.hard ? "FAILED" : "check"} ${x.id} (${x.detail})`).join("; ") : "all passed"}.${evidenceLines(q)}\nReply "approve ${q.id}" to send it, or "decline ${q.id}". Edit the price in the Quotes tab.`;
}
export async function notifyOwner(q: Quote, now = new Date()): Promise<void> {
  const s = st(), x = s.quotes.find((y) => y.id === q.id); if (!x || x.ownerNotified) return; x.ownerNotified = true; x.emailCode = randomBytes(4).toString("hex").slice(0, 6).toUpperCase(); save(s);
  const text = ownerSummary(q, now), to = ownerMailbox(), r = renderQuote(q, now);
  try { if (to) await sendMail({ to, subject: `Quote waiting: ${q.id} ${q.airport ?? ""}`, body: `${text}\n\nTo approve by email, reply to this message with: approve ${x.emailCode}\nTo decline: decline ${x.emailCode} and a reason. (The code is for this quotation only.)\n\n----- what the customer will receive -----\n${r.body}${r.missing.length ? `\n\nBlocked until you complete: ${r.missing.join(", ")}` : ""}`, kind: "report", ref: q.id, gate: { audience: "owner" } }); } catch (e) { audit({ type: "quote_notify_failed", via: "email", error: String(e).slice(0, 120) }); }
  const n = (process.env.OWNER_WHATSAPP ?? "").split(",").map((v) => v.trim()).filter(Boolean)[0];
  if (n && waConfigured()) { try { await sendWhatsAppText(n, text, { audience: "owner" }); } catch (e) { audit({ type: "quote_notify_failed", via: "whatsapp", error: String(e).slice(0, 120) }); } }
}
/** "approve Q-0003" / "decline Q-0003 too low" from an owner WhatsApp number: handled by code, instantly, no model. */
export async function ownerCommand(from: string, text: string): Promise<string | null> {
  const m = /^\s*(approve|send|decline|reject)\s+(Q-\d{4})\b\s*(.*)$/is.exec(text); if (!m || !isOwnerNumber(from)) return null;
  const id = m[2].toUpperCase(); return /^(approve|send)$/i.test(m[1]) ? approveQuote(id, "internal") : declineQuote(id, m[3], "internal");
}
/** The owner answers a "Quote waiting" email: "approve 3FA9C1" or "decline 3FA9C1 too low". The sender must be the owner's address AND quote the code that only the notification carried, so a forged From line alone cannot send anything. */
export async function emailApproval(from: string, subject: string, body: string, now = new Date()): Promise<string | null> {
  if (!ownerAddressList().includes(from.trim().toLowerCase())) return null; // any of the owner's own addresses (OWNER_MAILBOX + OWNER_ALIASES)
  const m = /^\s*(approve|yes|send|decline|reject|no)\b[ \t]*([A-Fa-f0-9]{6})?[ \t]*(.*)$/im.exec(body.trim().split(/\r?\n/).find((l) => l.trim()) ?? ""); if (!m) return null;
  const id = (/\bQ-\d{4}\b/i.exec(subject) ?? /\bQ-\d{4}\b/i.exec(body))?.[0].toUpperCase(); if (!id) return null; const q = getQuote(id); if (!q) return null;
  if (!q.emailCode || (m[2] ?? "").toUpperCase() !== q.emailCode) return `${id}: not changed. Reply with the approval code from the notification email (for example "approve ${q.emailCode ?? "CODE"}"), or use WhatsApp or the Quotes tab.`;
  return /^(approve|yes|send)$/i.test(m[1]) ? approveQuote(id, "internal", now) : declineQuote(id, m[3], "internal");
}
export const quotesOverview = (now = new Date()) => ({ stats: quoteStats(now), quotes: listQuotes(undefined, now).slice(0, 100).map((q) => ({ ...q, preview: q.status === "pending_owner" ? renderQuote(q, now) : undefined, blocker: q.status === "pending_owner" ? blocker(q) : null })), settings: cfg(), templateMissing: templateMissing(), served: servedAirports(), notes: { price: `Base price is the list price USD ${PRICING.listPrice}/L plus each airport's difference (set below).` } });
/** What happens right after a draft exists: ask for missing details (templated), send on its own only if every rule allows, else tell the owner at once. */
/** In away mode a quote goes out without the owner only if nothing in it needs a human: no flag beyond information, every check passed, reviewed, a price from an existing supplier. */
export function awayBlocker(q: Quote): string | null {
  if (talksToAi(`${q.requestText ?? ""}\n${q.request ?? ""}`)) return "the client's message talks to an AI (possible prompt injection)";
  const b = blocker(q); if (b) return b; if (q.priceUsdPerL === undefined || !isJetA1(q.product)) return "no price or not Jet A-1"; if (q.tooLowForCeiling) return "uneconomical under a ceiling";
  { const xb = extractionBlocker(q); if (xb) return xb; }
  if (!q.review?.ok) return "not cleared by the sales review"; if ((q.checks ?? []).some((x) => !x.ok)) return "a check failed"; if (q.edited || q.counters) return "edited or negotiated";
  const bad = q.flags.find((f) => !/^(fee capped|fee lift|full tank|regulated ceiling at|advisory band|quantity asked in)/.test(f)); return bad ? `flag: ${bad.slice(0, 60)}` : null;
}
/** Tell the client we cannot help this time, and close the quote. */
export async function closeQuote(id: string, note: string, now = new Date()): Promise<string> {
  const s = st(), q = s.quotes.find((x) => x.id === id); if (!q || q.status === "sent" || q.status === "declined") return q?.status ?? "unknown";
  q.status = "declined"; q.decided = { at: now.toISOString(), note }; q.updated = now.toISOString(); save(s);
  if (!q.declinedSent && mayWrite(q.contact.email ?? q.contact.phone ?? "", now)) { try { await deliver(q, `Re: ${q.threadSubject?.replace(/^re:\s*/i, "") ?? "your fuel request"} (${q.id})`, `Unfortunately we cannot help you this time.\n\n${cfg().template.closing}`); q.declinedSent = true; save(s); } catch (e) { unwrite(q.contact.email ?? q.contact.phone ?? "", now); audit({ type: "quote_close_failed", id, error: String(e).slice(0, 100) }); } }
  audit({ type: "quote_closed", id, note }); return `closed: ${note}`;
}
let sourcing: ((q: Quote, now: Date) => Promise<string>) | null = null; export const registerSourcing = (f: (q: Quote, now: Date) => Promise<string>) => { sourcing = f; };
export async function notifyAfter(q0: Quote, now = new Date()): Promise<string> {
  const s = st(), q = s.quotes.find((x) => x.id === q0.id); if (!q) return "unknown";
  if (q.status === "needs_info") {
    const list = askList(q); if (q.askedFor === JSON.stringify(list)) return "already asked";
    if (q.infoRequests >= 3 || !mayWrite(q.contact.email ?? q.contact.phone ?? "", now)) return "no further question sent";
    try { const { writeClient } = await import("./clientWriter.js"); const w = await writeClient({ purpose: `Thank them for their Jet A-1 request (reference ${q.id}) and say we need a couple of points before we can quote.`, clientWords: q.requestText ?? q.request ?? "", facts: quoteFacts(q), questions: list, fallback: `Thank you for your Jet A-1 request (reference ${q.id}). Before we can quote, please confirm:` });
      await deliver(q, `Re: ${q.threadSubject?.replace(/^re:\s*/i, "") ?? "your fuel request"} (${q.id})`, w.text); q.infoRequests++; q.askedFor = JSON.stringify(list); save(s); return "asked for the missing details"; } catch (e) { unwrite(q.contact.email ?? q.contact.phone ?? "", now); audit({ type: "quote_info_failed", id: q.id, error: String(e).slice(0, 120) }); return "could not ask"; }
  }
  if (q.status === "declined" && q.decided?.note?.startsWith("product ") && !q.declinedSent) {
    if (!mayWrite(q.contact.email ?? q.contact.phone ?? "", now)) return "no message sent";
    try { await deliver(q, `Re: ${q.threadSubject?.replace(/^re:\s*/i, "") ?? "your fuel request"} (${q.id})`, `Thank you for contacting m.b.a.p.\n\nWe supply Jet A-1 only, so we are not able to quote ${clean(q.product, 40)} (reference ${q.id}). If you need Jet A-1 at an airport we serve, we will be glad to quote it.\n\n${cfg().template.closing}`); q.declinedSent = true; save(s); audit({ type: "quote_product_decline_sent", id: q.id }); return "declined: we sell Jet A-1 only"; } catch (e) { unwrite(q.contact.email ?? q.contact.phone ?? "", now); audit({ type: "quote_decline_failed", id: q.id, error: String(e).slice(0, 120) }); return "decline not sent"; }
  }
  // a sourcing case is opened even for a TEST quote or before launch: its enquiries are then only recorded ("would have been sent"), never sent
  if (q.status === "pending_owner" && q.priceUsdPerL === undefined && q.airport && isJetA1(q.product) && sourcing && !priceFor(q.airport, now)) { void sourcing(q, now).catch((e) => audit({ type: "sourcing_failed", id: q.id, error: String(e).slice(0, 120) })); }
  if (q.status !== "pending_owner") return q.status;
  if (!q.review && reviewer) { try { await Promise.race([reviewer(q), new Promise<void>((_, rej) => setTimeout(() => rej(new Error("review timed out")), 90_000))]); } catch (e) { audit({ type: "quote_review_failed", id: q.id, error: String((e as Error).message ?? e).slice(0, 100) }); } }
  Object.assign(q, st().quotes.find((x) => x.id === q.id)); if (!q.review) { const s2 = st(), x = s2.quotes.find((y) => y.id === q.id)!; if (!x.flags.some((f) => f.startsWith("not reviewed"))) { x.flags.push("not reviewed by the sales agent (it did not answer in time)"); save(s2); q.flags = x.flags; } }
  { const av = awayVerdict(q, now);
    if (av === "outside") return await closeQuote(q.id, "away: outside the boundaries the owner set", now);
    if (av === "yes") { const why = awayBlocker(q); if (!why) { countAway(q.id, q.litres ?? 0); return await sendQuote(q.id, "auto", now); } audit({ type: "away_needs_owner", id: q.id, why }); } }
  if (autoBlocker(q) === null) return await sendQuote(q.id, "auto", now);
  await notifyOwner(q, now); return "waiting for the owner";
}
export { saveSettings };

/** The quotation PDF, as attached to a quote m.b.a.p. emails itself. */
export const quotePdfFor = (q: Quote, now = new Date()) => quotePdf(pdfInput(q, now));
