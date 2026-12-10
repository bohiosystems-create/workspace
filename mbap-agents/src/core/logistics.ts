import { chaseOwner, tellOwner } from "./ownerNotify.js";
import { recommendSupplier } from "./supplierVolume.js";
import { parseUtc } from "./clock.js";
import { utcDay } from "./clock.js";
import { costInUse, listQuotes, quoteIsLive } from "./procurement.js";
import { logBooking, setMetered, bookingFor } from "./bookings.js";
import { awayActive, getAway } from "./away.js";
const awayJob = (quoteId: string) => awayActive() && getAway().quotes.includes(quoteId);
import { sendSms } from "./twilio.js";
import { recordSale, discountOf } from "./pricingModel.js";
import { audit } from "./audit.js";
import { withCostRef } from "./usage.js";
import { queueRelay } from "./instinctRelay.js";
import { loadJson, saveJson } from "./persist.js";
import { sendMail } from "./mail.js";
import { blockSupplierMail, isTestQuote } from "./supplierGuard.js";
import { mailboxOf } from "./mailboxes.js";
import { getSettings } from "./settings.js";
import { isSuppressed, ownerMailbox } from "./outreach.js";
import { sendWhatsAppText, waConfigured, digits } from "./whatsapp.js";
import { isOwnerNumber } from "./lines.js";
import { looksLikePnl } from "./pnlGuard.js";
import { countryOf } from "../data/countries.js";
import { getQuote, threadOf, setDetailsAsked, markConfirmed, mayWrite, servedAirports, type Contact, type Quote } from "./quoting.js";
import { listSuppliers } from "./procurement.js";
import { getAirport } from "../data/airports.js";
import type { Session } from "./types.js";

/**
 * Logistics: a confirmed sale becomes an uplift job. The sales agent collects the flight details; CODE checks them, builds every message from fixed templates,
 * addresses them only to parties the owner (or a cleared supplier record) put on file for that airport, keeps price, cost and margin out of all of them,
 * and holds each message for the owner unless auto-send is on. The Logistics agent reads replies, records what was confirmed and chases; it cannot invent an address.
 */
export const GAL = 3.785411784;
export type Role = "refueller" | "depot" | "handler" | "airport_ops";
export const ROLES: Role[] = ["refueller", "depot", "handler", "airport_ops"];
export interface Party { id: string; icao: string; role: Role; name: string; email: string; phone?: string; notes?: string }
export interface Details { aircraftType?: string; registration?: string; eta?: string; etd?: string; itinerary?: string; litres?: number; operatorName?: string; crewName?: string; crewPhone?: string; crewEmail?: string }
export type JobStatus = "awaiting_details" | "coordinating" | "confirmed" | "fuelled" | "cancelled";
export interface Job {
  id: string; quoteId: string; created: string; updated: string; status: JobStatus; channel: Quote["channel"]; contact: Contact; mailbox?: string; threadSubject?: string;
  airport: string; airportName: string; quotedLitres: number; details: Details; originalQuantity?: { value: number; unit: "litres" | "usgal" };
  infoRequests: number; confirmedSlot?: string; releaseRef?: string; refuellerContact?: string; actualLitres?: number; deliveryDoc?: string; events: { ts: string; text: string }[]; planned?: boolean; cancelled?: string; etaAlerted?: boolean;
  /** the fuel supplier for this uplift: chosen by the owner (or the only one with a live price). Its litres count toward that supplier's volume (supplierVolume.ts). */
  supplierId?: string; supplierName?: string; supplierCostUsdPerL?: number; supplierChoice?: { by: "owner" | "only_one"; at: string; followedRec: boolean };
  /** tellus's recommendation when the order was opened; the fuel request waits for the owner's choice while more than one supplier is possible */
  supplierRec?: { supplierId?: string; name?: string; cheapestId?: string; candidates: number; text: string; at: string };
}
export type MKind = "fuel_request" | "depot_release" | "handler_notice" | "update" | "chase" | "clarification" | "cancel" | "customer_update";
export interface JMsg { id: string; jobId: string; partyId?: string; role?: Role | "customer"; to: string; subject: string; body: string; kind: MKind; status: "pending" | "sent" | "rejected"; created: string; resolved?: string }
/** Who puts the fuel into the aircraft at an airport: the fuel supplier itself (Total, Vivo...), or a separate third-party refueller (where the oil companies are not on the field). */
export interface Airfield { by: "supplier" | "third_party"; note?: string; updated: string }
interface Store { seq: number; mseq: number; pseq: number; jobs: Job[]; messages: JMsg[]; parties: Party[]; alerts: { ts: string; jobId?: string; text: string; urgent: boolean }[]; airfields?: Record<string, Airfield> }
const st = (): Store => loadJson<Store>("logistics", { seq: 0, mseq: 0, pseq: 0, jobs: [], messages: [], parties: [], alerts: [] });
const save = (s: Store) => saveJson("logistics", s);
const clean = (v: unknown, n = 160): string | undefined => { const t = String(v ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n); return t || undefined; };
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;
const cfg = () => getSettings().logistics;
/** A refueller, depot or handler on file (exact address). */
export const isLogisticsParty = (addr: string) => { const a = addr.trim().toLowerCase(); return !!a && st().parties.some((p) => p.email.trim().toLowerCase() === a); };
const ownerOnly = (a: Session["actor"]["kind"]) => (a === "internal" ? null : "REFUSED: only the owner can do that.");
const fmtL = (n: number) => `${n.toLocaleString("en-US")} litres (${Math.round(n / GAL).toLocaleString("en-US")} US gallons)`;

// ---------------------------------------------------------------- the people at the airfield
export const listJobs = (status?: JobStatus) => st().jobs.filter((j) => !status || j.status === status).sort((a, b) => b.updated.localeCompare(a.updated));
export const getJob = (id: string) => st().jobs.find((j) => j.id === id);
export const jobMessages = (jobId?: string) => st().messages.filter((m) => !jobId || m.jobId === jobId);
export const pendingMessages = () => st().messages.filter((m) => m.status === "pending");
/** Explicit parties the owner entered, plus cleared depot/into-plane suppliers from Procurement that serve the airport (as refuellers). Never anyone else. */
export function partiesFor(icao: string): Party[] {
  const s = st(), I = icao.toUpperCase(), own = s.parties.filter((p) => p.icao === I), haveRefueller = own.some((p) => p.role === "refueller"), by = s.airfields?.[I]?.by;
  // the owner said the supplier refuels here: a cleared fuel supplier at the airport is the refueller too; a third-party airfield needs its refueller listed by name
  const fromProc = by === "third_party" ? [] : listSuppliers().filter((x) => (x.status === "incumbent" || x.status === "approved") && (x.category === "depot_into_plane" || (by === "supplier" && x.category === "fuel_supply")) && x.email && x.airports.includes(I) && !own.some((p) => p.email.toLowerCase() === x.email!.toLowerCase()) && !haveRefueller)
    .map((x): Party => ({ id: `SUP:${x.id}`, icao: I, role: "refueller", name: x.name, email: x.email!, phone: x.phone, notes: "from Procurement (cleared supplier)" }));
  return [...own, ...fromProc];
}
export const allParties = () => st().parties;
export const airfieldOf = (icao: string): Airfield | undefined => st().airfields?.[icao.toUpperCase()];
/** The owner records who refuels at an airport, and any nuance ("Total supplies, Swissport puts it in", "handler must be booked 24 h ahead"). */
export function setAirfield(icao: string, by: Airfield["by"], note: string | undefined, actor: Session["actor"]["kind"], now = new Date()): string {
  const d = ownerOnly(actor); if (d) return d; const a = getAirport(icao); if (!a) return "REFUSED: unknown airport."; if (by !== "supplier" && by !== "third_party") return "REFUSED: by must be supplier or third_party.";
  const s = st(); s.airfields ??= {}; s.airfields[a.icao] = { by, note: clean(note, 400), updated: now.toISOString() }; save(s); audit({ type: "airfield_saved", icao: a.icao, by });
  return `${a.icao}: ${by === "supplier" ? "the fuel supplier refuels" : "a third-party refueller puts the fuel in"}${s.airfields[a.icao].note ? ` (${s.airfields[a.icao].note})` : ""}.`;
}
/** Every airport we serve or have people at, by country, with its people and who refuels there. */
export function airfieldsByCountry() {
  const s = st(), icaos = [...new Set([...servedAirports(), ...s.parties.map((p) => p.icao)])];
  const rows = icaos.map((icao) => { const a = getAirport(icao), c = countryOf(icao), f = s.airfields?.[icao]; return { icao, iata: a?.iata ?? null, name: a?.name ?? icao, country: c.country, continent: c.continent, by: f?.by ?? null, note: f?.note ?? "", parties: partiesFor(icao), served: servedAirports().includes(icao) }; });
  const by = new Map<string, typeof rows>(); for (const r of rows) by.set(r.country, [...(by.get(r.country) ?? []), r]);
  return [...by.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([country, airports]) => ({ country, continent: airports[0].continent, airports: airports.sort((x, y) => x.name.localeCompare(y.name)) }));
}
/** Served airports with nobody to arrange the fuel: no refueller on file and no cleared into-plane supplier. Every one needs one before launch. */
export const airportsWithoutRefueller = (): string[] => servedAirports().filter((icao) => !partiesFor(icao).some((p) => p.role === "refueller"));
export function saveParty(i: { id?: string; icao: string; role: Role; name: string; email: string; phone?: string; notes?: string }, actor: Session["actor"]["kind"]): string {
  const d = ownerOnly(actor); if (d) return d;
  const a = getAirport(i.icao); if (!a) return "REFUSED: unknown airport."; if (!ROLES.includes(i.role)) return "REFUSED: role must be refueller, depot, handler or airport_ops."; if (!EMAIL.test(i.email)) return "REFUSED: invalid email address.";
  if (isSuppressed(i.email)) return "REFUSED: that address asked not to be contacted.";
  const s = st(), p: Party = { id: i.id ?? `PT-${String(++s.pseq).padStart(4, "0")}`, icao: a.icao, role: i.role, name: clean(i.name, 80) ?? "", email: i.email.trim().toLowerCase(), phone: clean(i.phone, 40), notes: clean(i.notes, 200) };
  if (!p.name) return "REFUSED: a name is needed."; const ix = s.parties.findIndex((x) => x.id === p.id); if (ix >= 0) s.parties[ix] = p; else s.parties.push(p); save(s); audit({ type: "logistics_party_saved", id: p.id, icao: p.icao, role: p.role }); return `${p.id} saved: ${p.name} (${p.role}) at ${p.icao}.`;
}
export function removeParty(id: string, actor: Session["actor"]["kind"]): string { const d = ownerOnly(actor); if (d) return d; const s = st(), n = s.parties.length; s.parties = s.parties.filter((p) => p.id !== id); save(s); return s.parties.length < n ? `${id} removed.` : "REFUSED: unknown party."; }

// ---------------------------------------------------------------- confirming a sale: the details we must have
export const REQUIRED_LABELS: Record<string, string> = { aircraftType: "aircraft type", registration: "aircraft registration", eta: "ETA (date, time, and whether UTC or local)", etd: "ETD (date, time, and whether UTC or local)", itinerary: "itinerary (route, for example DXB - NBO - JRO)", litres: "quantity required, in litres or US gallons", operatorName: "operator name (company)", crew: "flight crew contact (name and a phone number or email)" };
export function missingDetails(d: Details): string[] {
  const m: string[] = []; for (const k of ["aircraftType", "registration", "eta", "etd", "itinerary", "litres", "operatorName"] as const) if (!d[k]) m.push(k);
  if (!d.crewName || !(d.crewPhone || d.crewEmail)) m.push("crew"); return m;
}
const when = (v?: string) => (v ? parseUtc(v) : NaN); // a time typed without a zone is UTC
export interface SaleInput { quoteId: string; aircraftType?: string; registration?: string; eta?: string; etd?: string; itinerary?: string; quantity?: number; unit?: "litres" | "usgal"; operatorName?: string; crewName?: string; crewPhone?: string; crewEmail?: string }
export interface Origin { channel: Quote["channel"]; email?: string; phone?: string }
export type SaleResult = { ok: true; job: Job; missing: string[]; created: boolean } | { ok: false; error: string };
const day = utcDay; // the one clock (clock.ts)
const same = (c: Contact, o: Origin) => !!((o.email && c.email?.toLowerCase() === o.email.toLowerCase()) || (o.phone && c.phone && digits(c.phone) === digits(o.phone)));

/** Record the customer's acceptance with the flight details. Missing details keep the job in "awaiting_details"; the customer is asked for them. */
export async function confirmSale(i: SaleInput, o: Origin | "panel", now = new Date()): Promise<SaleResult> {
  const q = getQuote(i.quoteId); if (!q) return { ok: false, error: "unknown quote" };
  if (o !== "panel" && !same(q.contact, o)) return { ok: false, error: "that quote belongs to someone else" };
  const already = st().jobs.some((x) => x.quoteId === q.id && x.status !== "cancelled"); // the sale was confirmed in time: later details and changes are still taken
  if (!already && q.status !== "sent" && !(q.status === "expired" && q.sent)) return { ok: false, error: `quote ${q.id} has not been sent to the customer (it is ${q.status}): only a quotation the owner approved can be confirmed` };
  if (!already && q.validUntil && q.validUntil < day(now)) return { ok: false, error: `quote ${q.id} expired on ${q.validUntil}: a new quotation is needed` };
  if (!q.airport || !q.litres) return { ok: false, error: "the quote has no airport or quantity" };
  const s = st(); let j = s.jobs.find((x) => x.quoteId === q.id && x.status !== "cancelled"), created = false;
  if (!j) { { const std = q.standardUsdPerL ?? q.priceUsdPerL; if (std !== undefined && q.priceUsdPerL !== undefined) recordSale(q.id, q.litres, discountOf(std, q.priceUsdPerL, q.litres), q.upliftDate, now); if (q.priceUsdPerL !== undefined) logBooking({ quoteId: q.id, client: [q.contact.company, q.contact.name].filter(Boolean).join(", ") || (q.contact.email ?? q.contact.phone ?? "?"), airport: q.airport!, upliftDate: q.upliftDate, priceUsdPerL: q.priceUsdPerL, litres: q.litres }, now); } j = { id: `U-${String(++s.seq).padStart(4, "0")}`, quoteId: q.id, created: now.toISOString(), updated: now.toISOString(), status: "awaiting_details", channel: q.channel, contact: { ...q.contact }, mailbox: q.mailbox, threadSubject: q.threadSubject, airport: q.airport, airportName: q.airportName ?? q.airport, quotedLitres: q.litres, details: {}, infoRequests: 0, events: [] }; s.jobs.push(j); created = true; recommendAtStart(s, j, q, now); }
  if (j.status === "fuelled") return { ok: false, error: `${j.id} is already fuelled` };
  if (created) { if (q.litres) j.details.litres ??= q.litres; if (q.aircraft) j.details.aircraftType ??= q.aircraft; if (q.registration && /^[A-Z0-9-]{2,10}$/.test(q.registration)) j.details.registration ??= q.registration; } // what the quotation already has is never asked again
  const before = JSON.stringify(j.details), d = j.details;
  const set = (k: keyof Details, v: string | undefined, n = 80) => { const t = clean(v, n); if (t) (d as any)[k] = t; };
  set("aircraftType", i.aircraftType, 60); set("operatorName", i.operatorName, 100); set("itinerary", i.itinerary, 200); set("crewName", i.crewName, 80); set("crewPhone", i.crewPhone, 40);
  if (i.registration) { const r = i.registration.trim().toUpperCase().replace(/\s+/g, ""); if (/^[A-Z0-9-]{2,10}$/.test(r)) d.registration = r; else return { ok: false, error: "that is not a plausible aircraft registration" }; }
  if (i.crewEmail) { if (EMAIL.test(i.crewEmail.trim())) d.crewEmail = i.crewEmail.trim().toLowerCase(); else return { ok: false, error: "the crew email address is not valid" }; }
  for (const k of ["eta", "etd"] as const) if (i[k]) { if (Number.isNaN(when(i[k]))) return { ok: false, error: `cannot read ${k.toUpperCase()} "${clean(i[k], 40)}": use a date and time, for example 2026-12-20 14:30 UTC` }; d[k] = clean(i[k], 40); }
  if (d.eta && d.etd && when(d.etd) < when(d.eta)) return { ok: false, error: "the ETD is before the ETA" };
  if (d.eta && when(d.eta) < now.getTime() - 36e5) return { ok: false, error: "the ETA is in the past" };
  if (i.quantity !== undefined) {
    if (!(i.quantity > 0)) return { ok: false, error: "the quantity must be positive" }; const unit = i.unit ?? "litres", litres = Math.round(unit === "usgal" ? i.quantity * GAL : i.quantity);
    if (litres < q.litres * 0.9 || litres > q.litres * 1.1) return { ok: false, error: `${litres.toLocaleString("en-US")} litres is more than 10% away from the ${q.litres.toLocaleString("en-US")} litres quoted: a new quotation is needed for that quantity (draft_quote)` };
    d.litres = litres; j.originalQuantity = { value: i.quantity, unit };
  }
  if (j.status === "coordinating" || j.status === "confirmed") { const lock = ["eta", "etd", "registration", "litres", "aircraftType"] as const, prev = JSON.parse(before) as Details, ch = lock.filter((k) => prev[k] !== undefined && prev[k] !== d[k]); if (ch.length) { j.events.push({ ts: now.toISOString(), text: `details changed: ${ch.map((k) => `${k} ${prev[k]} -> ${d[k]}`).join("; ")}` }); await planMessages(j, "update", `Changes: ${ch.map((k) => `${k}: ${prev[k]} -> ${d[k]}`).join("; ")}.`, now, s); } }
  const missing = missingDetails(d); j.updated = now.toISOString(); if (created) { const t = supplierTerms(q.airport, now); if (t) j.events.push({ ts: now.toISOString(), text: `supplier terms to observe: ${t}` }); }
  if (!missing.length && j.status === "awaiting_details") { j.status = "coordinating"; j.events.push({ ts: now.toISOString(), text: "sale confirmed with complete details" }); markConfirmed(q.id, j.id); await planMessages(j, undefined, undefined, now, s); }
  else if (created) { j.events.push({ ts: now.toISOString(), text: "sale confirmed, details still needed" }); markConfirmed(q.id, j.id); }
  save(s); audit({ type: "logistics_sale_confirmed", job: j.id, quote: q.id, airport: j.airport, missing: missing.length });
  if (missing.length && j.status === "awaiting_details") await askCustomer(j, missing, now);
  return { ok: true, job: getJob(j.id)!, missing, created };
}
export const detailsRequestText = (j: Job, missing: string[]) => `Thank you for confirming. To arrange your fuel at ${j.airportName} (${j.airport}) we need the following for the refuelling team (reference ${j.id}):\n\n${missing.map((k) => `- ${REQUIRED_LABELS[k] ?? k}`).join("\n")}\n\nPlease reply with these details. Your confirmed quotation stands for ${j.quotedLitres.toLocaleString("en-US")} litres.`;
/** One "details needed" email: none when the client was already asked for exactly these (in the acceptance note) within two days, or has answered them. */
async function askCustomer(j: Job, missing: string[], now: Date) { return withCostRef(j.quoteId, () => askCustomerInner(j, missing, now)); }
async function askCustomerInner(j: Job, missing: string[], now: Date) {
  const q = getQuote(j.quoteId), asked = q?.detailsAsked; if (asked && Date.parse(asked.at) > now.getTime() - 48 * 36e5 && missing.every((k) => asked.items.includes(k))) { audit({ type: "logistics_ask_skipped", job: j.id, why: "already asked" }); return; }
  if (j.infoRequests >= 3 || !mayWrite(j.contact.email ?? j.contact.phone ?? "", now)) return;
  try { const { writeClient } = await import("./clientWriter.js"), w = await writeClient({ purpose: `Thank them for confirming their order (reference ${j.id}, ${j.airportName} ${j.airport}) and say that to arrange the fuel with the refuelling team we need a few flight details, listed after your text.`, clientWords: q?.requestText ?? "", facts: [`reference ${j.id}`, `airport ${j.airportName} (${j.airport})`, `${j.quotedLitres.toLocaleString("en-US")} litres`], questions: missing.map((k) => REQUIRED_LABELS[k] ?? k), fallback: `Thank you for confirming. To arrange your fuel at ${j.airportName} (${j.airport}) with the refuelling team, please send us (reference ${j.id}):` });
    await deliverCustomer(j, `Re: ${j.threadSubject?.replace(/^re:\s*/i, "") ?? "your fuel order"} (${j.id}: flight details)`, w.text); const s = st(), x = s.jobs.find((y) => y.id === j.id); if (x) { x.infoRequests++; save(s); } if (q) setDetailsAsked(q.id, missing, now); } catch (e) { audit({ type: "logistics_ask_failed", job: j.id, error: String(e).slice(0, 120) }); }
}
async function deliverCustomer(j: Job, subject: string, body: string) {
  if (j.channel === "instinct") { // older jobs opened through Instinct: queued as before, and a client with an email address gets it from the quote mailbox straight away
    const id = await queueRelay({ kind: "info", jobId: j.id, quoteId: j.quoteId, to: { name: j.contact.name, company: j.contact.company, email: j.contact.email, phone: j.contact.phone }, subject, body }); if (!j.contact.email) return;
    const { sendQueued } = await import("./instinctSend.js"), r = await sendQueued(id); if (r.status !== 200) audit({ type: "logistics_direct_send_failed", job: j.id, msg: id, status: r.status }); return; }
  if (j.channel === "sms" && j.contact.phone) { await sendSms(j.contact.phone, `${subject}\n\n${body}`, { audience: "client", quoteId: j.quoteId }); return; }
  if (j.channel === "whatsapp" || (!j.contact.email && j.contact.phone)) { await sendWhatsAppText(j.contact.phone!, `${subject}\n\n${body}`, { audience: "client", quoteId: j.quoteId }); return; }
  if (!j.contact.email) throw new Error("no email address"); const from = j.mailbox ?? mailboxOf("sdr-ae"), q = getQuote(j.quoteId), thread = q ? threadOf(q) : undefined; await sendMail({ to: j.contact.email, subject, body, kind: "care", ref: j.id, ...(thread && thread.mailbox.toLowerCase() === (from ?? thread.mailbox).toLowerCase() ? { thread } : {}), ...(from ? { from } : {}), gate: { audience: "client", quoteId: j.quoteId } });
}

// ---------------------------------------------------------------- the messages (fixed templates: no price, cost or margin exists in them)
const table = (rows: [string, string | undefined][]) => { const r = rows.filter((x): x is [string, string] => !!x[1]), w = Math.max(...r.map((x) => x[0].length)) + 2; return r.map(([k, v]) => `${k.padEnd(w)}${v}`).join("\n"); };
export function flightBlock(j: Job): string {
  const d = j.details; return table([["Reference", j.id], ["Operator", d.operatorName], ["Aircraft", [d.aircraftType, d.registration].filter(Boolean).join(", ")], ["ETA", d.eta], ["ETD", d.etd], ["Itinerary", d.itinerary], ["Product", "Jet A-1"], ["Quantity", d.litres ? fmtL(d.litres) : undefined], ["Airport", `${j.airportName} (${j.airport})`],
    ["Flight crew contact", [d.crewName, d.crewPhone, d.crewEmail].filter(Boolean).join(", ")]]);
}
const SIGN = "\n\nKind regards,\nMBAP Logistics, Dubai\nm.b.a.p.";
const REQ: Record<string, (j: Job, p: Party, note?: string) => { subject: string; body: string }> = {
  fuel_request: (j, p) => ({ subject: `Fuel request ${j.id}: ${j.details.registration} at ${j.airport}, ETA ${j.details.eta}`, body: `Dear ${p.name},\n\nMBAP requests into-plane fuelling at ${j.airportName} (${j.airport}) for the flight below.\n\n${flightBlock(j)}\n\nPlease confirm by reply, quoting ${j.id}:\n- that you can supply and fuel this aircraft in this window, and the slot you propose\n- the bowser or hydrant method and the time you need on the apron before the ETA\n- any documents, authority or release that you need from MBAP, and any permits or airport requirements for the operator\n- the name and telephone number of the person on duty${SIGN}` }),
  depot_release: (j, p) => ({ subject: `Depot release request ${j.id}: ${fmtL(j.details.litres ?? 0).split(" (")[0]} Jet A-1 for ${j.details.registration} at ${j.airport}`, body: `Dear ${p.name},\n\nPlease prepare the release of Jet A-1 from your depot at ${j.airportName} (${j.airport}) for the uplift below.\n\n${flightBlock(j)}\n\nPlease confirm by reply, quoting ${j.id}:\n- that the quantity can be released on the day, and your release reference\n- the quality documents that will accompany it (certificate of quality, batch number)\n- anything you need from MBAP or the operator before release${SIGN}` }),
  handler_notice: (j, p) => ({ subject: `Fuelling notice ${j.id}: ${j.details.registration} at ${j.airport}, ETA ${j.details.eta}`, body: `Dear ${p.name},\n\nFor your information and any airport or apron arrangements you handle: a fuel uplift is planned at ${j.airportName} (${j.airport}).\n\n${flightBlock(j)}\n\nIf you need anything further from us or the operator (permits, apron or stand allocation, access for the fuel truck), please reply quoting ${j.id}.${SIGN}` }),
};
const HEADLINE: Record<string, string> = { update: "UPDATE to our earlier request", chase: "REMINDER: we have not yet received your confirmation", clarification: "A question on our request", cancel: "CANCELLATION of our request" };
export function buildMessage(j: Job, p: Party, kind: MKind, note?: string): { subject: string; body: string } {
  if (kind === "fuel_request" || kind === "depot_release" || kind === "handler_notice") return REQ[kind](j, p);
  const n = note ? `\n\n${note}` : ""; const what = kind === "cancel" ? `Please cancel all arrangements for ${j.id} (${j.details.registration ?? "aircraft"} at ${j.airport}).${n}` : `${n.trim() ? n.trim() + "\n\n" : ""}Current details:\n\n${flightBlock(j)}`;
  return { subject: `${kind === "cancel" ? "CANCELLED" : kind === "chase" ? "Reminder" : kind === "update" ? "Update" : "Question"} ${j.id}: ${j.details.registration ?? "uplift"} at ${j.airport}`, body: `Dear ${p.name},\n\n${HEADLINE[kind]} (${j.id}).\n\n${what}${kind === "chase" ? "\n\nPlease confirm by reply." : ""}${SIGN}` };
}
const FREE_TEXT_BAD = /(price|pricing|margin|cost|usd|\$|discount|rate per|invoice|payment term)/i;
/** Queue (or send) the opening messages: refueller, depot, handler. Parties come from code only. */
/** The refuellers a fuel request goes to: a supplier-refueller only if it is the chosen supplier (or nobody was chosen and there is no choice to make). */
const refuellersFor = (j: Job, ps: Party[]) => ps.filter((p) => p.role === "refueller" && (!p.id.startsWith("SUP:") || !j.supplierId || p.id === `SUP:${j.supplierId}`));
const waitsForSupplier = (j: Job) => !j.supplierId && (j.supplierRec?.candidates ?? 0) > 1;
async function planMessages(j: Job, kind?: MKind, note?: string, now = new Date(), s = st()): Promise<number> {
  const ps = partiesFor(j.airport); let n = 0;
  if (!kind && waitsForSupplier(j)) alert(s, j.id, `${j.id}: choose the fuel supplier (tellus, Prices, Supplier volumes). The fuel request waits for your choice. ${j.supplierRec?.text ?? ""}`, false, now);
  const targets: [MKind, Party[]][] = kind ? [[kind, ps]] : [["fuel_request", waitsForSupplier(j) ? [] : refuellersFor(j, ps)], ["depot_release", ps.filter((p) => p.role === "depot")], ["handler_notice", ps.filter((p) => p.role === "handler" || p.role === "airport_ops")]];
  for (const [k, list] of targets) for (const p of list) { const b = buildMessage(j, p, k, note); n += (await addMessage(s, j, p, k, b, now)) ? 1 : 0; }
  if (!kind) { j.planned = true; if (!ps.some((p) => p.role === "refueller")) alert(s, j.id, `No refuelling partner is on file for ${j.airport}: add one in the Logistics tab. ${j.id} cannot be arranged until then.`, true, now); }
  return n;
}
async function addMessage(s: Store, j: Job, p: Party, kind: MKind, b: { subject: string; body: string }, now: Date): Promise<boolean> {
  if (looksLikePnl(b.body) || isSuppressed(p.email)) return false;
  if (s.messages.filter((m) => m.jobId === j.id).length >= 40) return false;
  if (s.messages.some((m) => m.jobId === j.id && m.partyId === p.id && m.kind === kind && m.status === "pending" && kind !== "update")) return false;
  const m: JMsg = { id: `UM-${String(++s.mseq).padStart(4, "0")}`, jobId: j.id, partyId: p.id, role: p.role, to: p.email, subject: b.subject, body: b.body, kind, status: "pending", created: now.toISOString() }; s.messages.push(m);
  if (cfg().autoSend || awayJob(j.quoteId)) { save(s); try { await deliverMsg(s, m, now); } catch (e) { if (!String(e).includes("UNPAID")) throw e; } } // unpaid: it waits for the payment
  return true;
}
/** When an order opens: tellus works out which supplier it recommends. One possible supplier is simply used; several are the owner's choice. */
function recommendAtStart(s: Store, j: Job, q: Quote, now: Date) {
  try {
    const r = recommendSupplier(j.airport, j.quotedLitres, { sellUsdPerL: q.priceUsdPerL }, now), pick = r.candidates.find((c) => c.recommended);
    j.supplierRec = { supplierId: r.recommended, name: pick?.name, cheapestId: r.cheapest, candidates: r.candidates.length, text: r.text, at: now.toISOString() };
    if (r.candidates.length === 1 && pick) { j.supplierId = pick.supplierId; j.supplierName = pick.name; j.supplierCostUsdPerL = pick.costUsdPerL; j.supplierChoice = { by: "only_one", at: now.toISOString(), followedRec: true }; j.events.push({ ts: now.toISOString(), text: `supplier: ${pick.name} (the only one with a live price here)` }); return; }
    if (r.candidates.length > 1) { j.events.push({ ts: now.toISOString(), text: `supplier to choose: ${r.text}` });
      const lines = r.candidates.map((c) => `- ${c.name}: ${c.costUsdPerL} USD/L${c.premiumUsdPerL ? ` (+${c.premiumUsdPerL.toFixed(4)}, ${c.extraUsd.toLocaleString("en-US")} USD on this order)` : " (cheapest)"}${c.recommended ? " **recommended**" : ""}; ${c.reasons.join("; ")}`).join("\n");
      void tellOwner(`Choose the supplier for ${j.id} at ${j.airport}${isTestQuote(q) ? " (TEST)" : ""}`, `${j.id}: ${j.quotedLitres.toLocaleString("en-US")} L at ${j.airportName} (${j.airport}).\n\n${r.text}\n\n${lines}\n\nYou decide: tick it in tellus (Prices, Supplier volumes and recommendations), or tell the desk "use <supplier> for ${j.id}". The fuel request waits for your choice.`, j.id).catch(() => undefined); }
  } catch (e) { audit({ type: "supplier_rec_failed", jobId: j.id, error: String(e).slice(0, 120) }); }
}
/** The owner's final choice of fuel supplier for an order. If the fuel request already went to another supplier, it must be cancelled first. */
export async function chooseSupplier(jobId: string, supplierId: string, actor: Session["actor"]["kind"], now = new Date()): Promise<string> {
  const d = ownerOnly(actor); if (d) return d;
  const s = st(), j = s.jobs.find((x) => x.id === jobId.trim().toUpperCase()); if (!j) return "REFUSED: unknown order.";
  if (j.status === "fuelled" || j.status === "cancelled") return `REFUSED: ${j.id} is ${j.status}.`;
  const sup = listSuppliers().find((x) => x.id === supplierId || x.name.toLowerCase() === supplierId.trim().toLowerCase()); if (!sup) return "REFUSED: unknown supplier.";
  if (sup.status !== "incumbent" && sup.status !== "approved") return `REFUSED: ${sup.name} is not a cleared supplier.`;
  const sentElsewhere = s.messages.find((m) => m.jobId === j.id && m.kind === "fuel_request" && m.status === "sent" && m.partyId?.startsWith("SUP:") && m.partyId !== `SUP:${sup.id}`);
  if (sentElsewhere) return `REFUSED: the fuel request for ${j.id} already went to ${sentElsewhere.to}. Cancel it with them first, then choose again.`;
  const r = recommendSupplier(j.airport, j.details.litres ?? j.quotedLitres, { sellUsdPerL: getQuote(j.quoteId)?.priceUsdPerL }, now), c = r.candidates.find((x) => x.supplierId === sup.id);
  s.messages = s.messages.filter((m) => !(m.jobId === j.id && m.kind === "fuel_request" && m.status === "pending" && m.partyId?.startsWith("SUP:") && m.partyId !== `SUP:${sup.id}`)); // a waiting request to another supplier is dropped
  j.supplierId = sup.id; j.supplierName = sup.name; j.supplierCostUsdPerL = c?.costUsdPerL; j.supplierChoice = { by: "owner", at: now.toISOString(), followedRec: r.recommended === sup.id }; j.updated = now.toISOString();
  j.events.push({ ts: now.toISOString(), text: `supplier chosen by the owner: ${sup.name}${c ? ` at ${c.costUsdPerL} USD/L` : " (no live price on file)"}${r.recommended && r.recommended !== sup.id ? ` (tellus recommended ${r.candidates.find((x) => x.recommended)?.name})` : ""}` });
  audit({ type: "supplier_chosen", jobId: j.id, supplierId: sup.id, followedRec: j.supplierChoice.followedRec }); save(s);
  let queued = 0; if (j.planned && !s.messages.some((m) => m.jobId === j.id && m.kind === "fuel_request")) { for (const p of refuellersFor(j, partiesFor(j.airport))) queued += (await addMessage(s, j, p, "fuel_request", buildMessage(j, p, "fuel_request"), now)) ? 1 : 0; save(s); }
  return `${j.id}: ${sup.name} is the supplier${c ? ` (${c.costUsdPerL} USD/L)` : ""}.${queued ? ` Fuel request ${cfg().autoSend ? "sent or queued" : "queued for your approval"} (it still waits for the payment).` : ""}${c ? "" : " Note: no live price from them at this airport is on file."}`;
}
function alert(s: Store, jobId: string | undefined, text: string, urgent: boolean, now: Date) { s.alerts.push({ ts: now.toISOString(), jobId, text, urgent }); if (s.alerts.length > 100) s.alerts.shift(); audit({ type: "logistics_alert", jobId, urgent }); if (urgent) void chaseOwner(`Logistics ${jobId ?? ""}: ${text}`, jobId ?? "alert").catch(() => undefined); } // a chase: WhatsApp only, the alert stays in tellus
async function deliverMsg(s: Store, m: JMsg, now: Date) {
  const j = s.jobs.find((x) => x.id === m.jobId)!, owner = ownerMailbox();
  if (m.role !== "customer" && blockSupplierMail(j.quoteId, `logistics_${m.kind}`, m.to)) { m.status = "rejected"; m.resolved = now.toISOString(); j.events.push({ ts: now.toISOString(), text: `${m.kind} to ${m.to} NOT sent: test quote or before launch (only TEST_SUPPLIERS addresses get test mail)` }); save(s); return; }
  if ((m.kind === "fuel_request" || m.kind === "depot_release") && getSettings().logistics.requirePaid !== false && !bookingFor(j.quoteId)?.paid) { j.events.push({ ts: now.toISOString(), text: `${m.kind} to ${m.to} held: ${j.quoteId} is not logged as paid` }); save(s); audit({ type: "logistics_held_unpaid", job: j.id, kind: m.kind }); throw new Error(`UNPAID: ${j.quoteId} is not logged as paid, so the fuel and depot release stay held. Log the payment once the money is in the bank (not on a client's proof alone), then dispatch again.`); }
  if (m.role === "customer") await deliverCustomer(j, m.subject, m.body); else await sendMail({ to: m.to, subject: m.subject, body: m.body, kind: "logistics", ref: m.jobId, from: mailboxOf("logistics") ?? owner, bcc: owner ? [owner] : undefined, gate: { audience: "supplier", quoteId: j.quoteId } });
  m.status = "sent"; m.resolved = now.toISOString(); j.events.push({ ts: now.toISOString(), text: `${m.kind} sent to ${m.role === "customer" ? "the customer" : m.to}` }); j.updated = now.toISOString(); save(s); audit({ type: "logistics_message_sent", id: m.id, job: j.id, kind: m.kind });
}
export async function resolveMessage(id: string, approve: boolean, actor: Session["actor"]["kind"], now = new Date()): Promise<string> {
  const d = ownerOnly(actor); if (d) return d; const s = st(), m = s.messages.find((x) => x.id === id); if (!m || m.status !== "pending") return "REFUSED: no such pending message.";
  if (!approve) { m.status = "rejected"; m.resolved = now.toISOString(); save(s); return `${id} discarded.`; }
  const j = s.jobs.find((x) => x.id === m.jobId); if (!j || j.status === "cancelled" && m.kind !== "cancel") return "REFUSED: the job is cancelled.";
  try { await deliverMsg(s, m, now); return (m.status as string) === "rejected" ? `${id} NOT sent: test quote, or before launch. No supplier or airport party is written to.` : `${id} sent to ${m.role === "customer" ? "the customer" : m.to}.`; } catch (e) { return `FAILED: ${String((e as Error).message ?? e).slice(0, 300)} It is still waiting.`; }
}
/** "dispatch U-0001": release every waiting message of a job. */
export async function dispatchJob(jobId: string, actor: Session["actor"]["kind"], now = new Date()): Promise<string> {
  const d = ownerOnly(actor); if (d) return d; const ids = pendingMessages().filter((m) => m.jobId === jobId).map((m) => m.id); if (!ids.length) return `Nothing is waiting for ${jobId}.`;
  const out: string[] = []; for (const id of ids) out.push(await resolveMessage(id, true, "internal", now)); return out.join("\n");
}
/** The agent's own messages: only a templated chase, update, question or cancellation to a listed party, with a short note. */
export async function queueMessage(i: { jobId: string; partyId: string; kind: "chase" | "update" | "clarification"; note?: string }, actor: Session["actor"]["kind"], now = new Date()): Promise<string> {
  if (actor !== "internal" && actor !== "system") return "REFUSED: not available in customer conversations.";
  const s = st(), j = s.jobs.find((x) => x.id === i.jobId); if (!j) return "REFUSED: unknown job."; if (j.status === "awaiting_details") return "REFUSED: the flight details are not complete yet.";
  if (j.status === "cancelled" || j.status === "fuelled") return `REFUSED: ${j.id} is ${j.status}.`;
  const p = partiesFor(j.airport).find((x) => x.id === i.partyId); if (!p) return "REFUSED: that party is not on file for this airport: you can only write to listed parties.";
  const note = clean(i.note, 400); if (note && (FREE_TEXT_BAD.test(note) || looksLikePnl(note))) return "REFUSED: the note mentions money (price, cost, margin, payment) or internal figures, which never go to the airfield: keep it operational.";
  if (i.kind === "chase") { const last = s.messages.filter((m) => m.jobId === j.id && m.partyId === p.id && m.status !== "rejected").at(-1); if (last && now.getTime() - Date.parse(last.created) < cfg().chaseHours * 36e5) return `REFUSED: wait ${cfg().chaseHours} hours between messages to the same party.`; if (s.messages.filter((m) => m.jobId === j.id && m.partyId === p.id && m.kind === "chase").length >= cfg().maxChases) return "REFUSED: chased enough times: raise it with the owner (alert_owner)."; }
  const added = await addMessage(s, j, p, i.kind, buildMessage(j, p, i.kind, note), now); save(s); return added ? (cfg().autoSend ? `Sent ${i.kind} to ${p.name}.` : `${i.kind} to ${p.name} saved for the owner's release (dispatch ${j.id}). It has NOT been sent.`) : "REFUSED: a similar message is already waiting or the job has too many messages.";
}
export function alertOwner(jobId: string | undefined, text: string, urgent: boolean, actor: Session["actor"]["kind"], now = new Date()): string { if (actor === "external") return "REFUSED: not available in customer conversations."; const s = st(); alert(s, jobId, clean(text, 500) ?? "", urgent, now); save(s); return "The owner has been alerted."; }

// ---------------------------------------------------------------- what the parties answered
export interface JobUpdate { status?: "confirmed" | "fuelled" | "cancelled"; confirmedSlot?: string; releaseRef?: string; refuellerContact?: string; actualLitres?: number; deliveryDoc?: string; note?: string; from?: string }
export async function updateJob(id: string, u: JobUpdate, actor: Session["actor"]["kind"], now = new Date()): Promise<string> {
  if (actor !== "internal" && actor !== "system") return "REFUSED: not available in customer conversations.";
  const s = st(), j = s.jobs.find((x) => x.id === id); if (!j) return "REFUSED: unknown job."; if (j.status === "awaiting_details") return "REFUSED: the flight details are not complete: the customer is being asked.";
  if (j.status === "cancelled") return "REFUSED: the job is cancelled."; const ts = now.toISOString(), log = (t: string) => j.events.push({ ts, text: t });
  if (u.note) log(`${u.from ? u.from + ": " : ""}${clean(u.note, 300)}`);
  if (u.confirmedSlot) j.confirmedSlot = clean(u.confirmedSlot, 120); if (u.releaseRef) j.releaseRef = clean(u.releaseRef, 80); if (u.refuellerContact) j.refuellerContact = clean(u.refuellerContact, 120); if (u.deliveryDoc) j.deliveryDoc = clean(u.deliveryDoc, 80);
  if (u.status === "confirmed") {
    if (!j.confirmedSlot) return "REFUSED: record the refueller's confirmed slot (confirmedSlot) first."; j.status = "confirmed"; log(`confirmed by the refueller: ${j.confirmedSlot}`);
    if (cfg().customerUpdates && !s.messages.some((m) => m.jobId === j.id && m.kind === "customer_update")) {
      const body = `Good news: the fuel arrangements for ${j.details.registration} at ${j.airportName} (${j.airport}) are confirmed.\n\n${table([["Reference", j.id], ["Slot", j.confirmedSlot], ["Release reference", j.releaseRef], ["Quantity", j.details.litres ? fmtL(j.details.litres) : undefined]])}\n\nIf your crew needs anything on arrival, or anything changes, contact us and quote ${j.id}: we coordinate with the fuelling team for you.\n\nMBAP Logistics`;
      const m: JMsg = { id: `UM-${String(++s.mseq).padStart(4, "0")}`, jobId: j.id, role: "customer", to: j.contact.email ?? j.contact.phone ?? "", subject: `Fuel confirmed ${j.id}: ${j.details.registration} at ${j.airport}`, body, kind: "customer_update", status: "pending", created: ts }; s.messages.push(m); save(s); if (cfg().autoSend) await deliverMsg(s, m, now);
    }
  }
  if (u.status === "fuelled") { if (!(u.actualLitres && u.actualLitres > 0)) return "REFUSED: record the litres actually delivered (actualLitres)."; j.actualLitres = Math.round(u.actualLitres); j.status = "fuelled"; log(setMetered(j.quoteId, j.actualLitres)); log(`fuelled: ${j.actualLitres} litres`); alert(s, j.id, `${j.id} fuelled: ${j.actualLitres.toLocaleString("en-US")} litres delivered to ${j.details.registration} at ${j.airport}. Ready to invoice (quote ${j.quoteId}).`, false, now); }
  if (u.status === "cancelled") { j.status = "cancelled"; j.cancelled = ts; log("cancelled"); for (const m of s.messages) if (m.jobId === j.id && m.status === "pending" && m.kind !== "cancel") { m.status = "rejected"; m.resolved = ts; } for (const p of partiesFor(j.airport)) if (s.messages.some((m) => m.jobId === j.id && m.partyId === p.id && m.status === "sent")) await addMessage(s, j, p, "cancel", buildMessage(j, p, "cancel", clean(u.note, 300)), now); }
  j.updated = ts; save(s); audit({ type: "logistics_job_updated", id, status: j.status }); return `${id} is ${j.status}.`;
}
/** Parties that have not answered: for the job's agent run. Code decides who is due, the agent only words nothing. */
export function dueChases(now = new Date()): { jobId: string; partyId: string; name: string; hoursSilent: number; etaHours: number | null }[] {
  const s = st(), out: ReturnType<typeof dueChases> = [];
  for (const j of s.jobs.filter((x) => x.status === "coordinating" || x.status === "confirmed")) for (const m of s.messages.filter((x) => x.jobId === j.id && x.status === "sent" && x.partyId && ["fuel_request", "depot_release"].includes(x.kind))) {
    const hrs = (now.getTime() - Date.parse(m.resolved ?? m.created)) / 36e5, replied = j.events.some((e) => e.ts > (m.resolved ?? m.created) && e.text.startsWith(`${m.partyId}:`));
    if (hrs >= cfg().chaseHours && !replied && !out.some((x) => x.jobId === j.id && x.partyId === m.partyId)) out.push({ jobId: j.id, partyId: m.partyId!, name: m.to, hoursSilent: +hrs.toFixed(1), etaHours: j.details.eta ? +((parseUtc(j.details.eta) - now.getTime()) / 36e5).toFixed(1) : null });
  }
  return out;
}
export const logisticsOverview = (now = new Date()) => { const s = st(); return { jobs: listJobs().slice(0, 60), messages: s.messages.filter((m) => m.status === "pending" || Date.parse(m.created) > now.getTime() - 7 * 864e5).slice(-80), parties: s.parties, alerts: s.alerts.slice(-20).reverse(), settings: cfg(), airfields: airfieldsByCountry(), due: dueChases(now), readyToInvoice: s.jobs.filter((j) => j.status === "fuelled"), required: REQUIRED_LABELS }; };
export const addEvent = (jobId: string, text: string, now = new Date()) => { const s = st(), j = s.jobs.find((x) => x.id === jobId); if (!j) return "REFUSED: unknown job."; j.events.push({ ts: now.toISOString(), text: clean(text, 300) ?? "" }); j.updated = now.toISOString(); save(s); return "Logged."; };

/** Code watches the clock: an uplift less than 24 hours away that the refueller has not confirmed is raised with the owner once, urgently. */
export function riskCheck(now = new Date()): string[] {
  const s = st(), out: string[] = [];
  for (const j of s.jobs.filter((x) => x.status === "coordinating" && !x.etaAlerted && x.details.eta)) { const h = (parseUtc(j.details.eta!) - now.getTime()) / 36e5; if (h < 24) { j.etaAlerted = true; const pend = s.messages.filter((m) => m.jobId === j.id && m.status === "pending").length; const t = `${j.id} (${j.details.registration} at ${j.airport}) lands in ${Math.max(0, Math.round(h))} hours and the refueller has not confirmed.${pend ? ` ${pend} message(s) are still waiting for your release: dispatch ${j.id}.` : ""}`; alert(s, j.id, t, true, now); out.push(t); } }
  if (out.length) save(s); return out;
}
/** "dispatch U-0001" from an owner WhatsApp number: code, no model. */
export async function ownerLogisticsCommand(from: string, text: string, now = new Date()): Promise<string | null> {
  const m = /^\s*(dispatch|release)\s+(U-\d{4})\b/i.exec(text); if (!m || !isOwnerNumber(from)) return null; return dispatchJob(m[2].toUpperCase(), "internal", now);
}

/** Terms of supply of the supplier behind today's price at an airport (notice, minimum, documents): the uplift is arranged to fit them. */
function supplierTerms(icao: string | undefined, now: Date): string | undefined {
  if (!icao) return undefined; const used = costInUse("all_in", icao, now) ?? costInUse("fuel", icao, now); // the supplier actually priced on the sheet, not the cheapest quote that happens to carry terms
  return used?.quoteId ? listQuotes({}).find((x) => x.id === used.quoteId)?.terms : undefined;
}
