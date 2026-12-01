import { randomBytes, randomInt } from "node:crypto";
import { audit } from "../core/audit.js";
import { loadJson, saveJson } from "../core/persist.js";
import { sendMail } from "../core/mail.js";
import { mailboxOf } from "../core/mailboxes.js";
import { mdToHtml } from "../core/markdown.js";
import { getSettings } from "../core/settings.js";
import * as dx from "./duffel.js";
import { getPassport, getTraveler, missingForFlight, type Traveler } from "./vault.js";

/**
 * Spending money on the owner's behalf. Rules enforced here, in code:
 *  1. Off unless PA_BOOKINGS=1.            2. Only the signed-in owner (the tools check the actor).
 *  3. Two steps: prepare -> a one-time code -> the OWNER must type "CONFIRM <code>" in their own message. The code reaches the model through a tool result,
 *     but confirm only works if the owner's literal message contains it, so a web page / hotel description / tool result can never trigger a booking.
 *  4. Per-booking and daily caps (PA_MAX_BOOKING, PA_DAILY_CAP, PA_CURRENCY). 5. Price re-checked right before paying. 6. Payment = Duffel balance only.
 */
export const bookingsEnabled = () => process.env.PA_BOOKINGS === "1";
const CUR = () => process.env.PA_CURRENCY ?? "USD";
const MAX_ONE = () => Number(process.env.PA_MAX_BOOKING ?? 2500), MAX_DAY = () => Number(process.env.PA_DAILY_CAP ?? 5000);
const TTL_MS = 10 * 60_000;

export interface Trip { id: string; kind: "flight" | "hotel"; title: string; start: string; end?: string; reference?: string; providerId: string; amount: number; currency: string; status: "booked" | "cancelled"; travelers: string[]; created: string; details: string }
const trips = () => loadJson<Trip[]>("trips", []);
export const listTrips = (upcomingOnly = false, now = new Date()) => trips().filter((t) => !upcomingOnly || ((t.end ?? t.start) >= now.toISOString().slice(0, 10) && t.status === "booked")).sort((a, b) => a.start.localeCompare(b.start));
const addTrip = (t: Omit<Trip, "id" | "created">) => { const all = trips(), trip = { id: "TR-" + randomBytes(3).toString("hex"), created: new Date().toISOString(), ...t }; all.push(trip); saveJson("trips", all); return trip; };

interface Pending { code: string; kind: "flight" | "hotel" | "hotel_cancel"; session: string; expires: number; amount: number; currency: string; summary: string; payload: any }
const pending = new Map<string, Pending>();

function spendCheck(amount: number, currency: string, now = new Date()): string | null {
  if (!bookingsEnabled()) return "Booking is switched off (PA_BOOKINGS is not 1). I can plan and search, but not book.";
  if (currency !== CUR()) return `This price is in ${currency} but spending limits are set in ${CUR()}. Ask the owner to change PA_CURRENCY and the limits, or pick another option.`;
  if (amount > MAX_ONE()) return `${amount} ${currency} is above the per-booking limit of ${MAX_ONE()}. The owner must raise PA_MAX_BOOKING first.`;
  const today = now.toISOString().slice(0, 10), spent = trips().filter((t) => t.status === "booked" && t.created.startsWith(today) && t.currency === currency).reduce((a, t) => a + t.amount, 0);
  if (spent + amount > MAX_DAY()) return `Today's limit of ${MAX_DAY()} ${currency} would be exceeded (${spent} already booked).`;
  return null;
}
function issue(p: Omit<Pending, "code" | "expires">): string {
  for (const [k, v] of pending) if (v.expires < Date.now()) pending.delete(k);
  for (const [k, v] of pending) if (v.session === p.session) pending.delete(k); // one open request per conversation
  const code = String(randomInt(1000, 10000)); pending.set(code, { ...p, code, expires: Date.now() + TTL_MS }); return code;
}
const isoDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

export async function prepareFlight(a: { offerId: string; travelers: string[]; session: string }) {
  const offer = await dx.getOffer(a.offerId);
  if (offer.expires_at && Date.parse(offer.expires_at) < Date.now()) return "REFUSED: this offer has expired. Search again.";
  const amount = Number(offer.total_amount), currency: string = offer.total_currency;
  const limit = spendCheck(amount, currency); if (limit) return `REFUSED: ${limit}`;
  const paxSlots: { id: string; type: string }[] = offer.passengers ?? [];
  if (a.travelers.length !== paxSlots.length) return `REFUSED: this offer is for ${paxSlots.length} passenger(s) but ${a.travelers.length} traveler name(s) were given.`;
  const people: Traveler[] = [];
  for (const n of a.travelers) { const t = getTraveler(n); if (!t) return `REFUSED: no saved profile for "${n}". Save their details first (name as on the passport, date of birth, title, gender, email, phone).`; const m = missingForFlight(t); if (m.length) return `REFUSED: ${n}'s profile is missing ${m.join(", ")}.`; people.push(t); }
  const docsRequired = !!offer.passenger_identity_documents_required;
  const passengers: unknown[] = [];
  for (const [i, t] of people.entries()) {
    const pp = getPassport(t.key);
    if (docsRequired && !pp) return `REFUSED: this fare requires passport details for ${t.givenName} ${t.familyName}, and none are stored. The owner must add them on the server with "npm run travel:passport" (never in chat). Passport numbers are kept out of this conversation on purpose.`;
    passengers.push({ id: paxSlots[i].id, title: t.title, gender: t.gender, given_name: t.givenName, family_name: t.familyName, born_on: t.bornOn, email: t.email, phone_number: t.phone,
      ...(pp ? { identity_documents: [{ type: "passport", unique_identifier: pp.number, issuing_country_code: pp.countryCode, expires_on: pp.expiresOn }] } : {}) });
  }
  const f = dx.slimOffer(offer);
  const summary = `${f.airline ?? "Flight"}: ${f.slices.map((s) => `${s.from}-${s.to} ${s.segments[0]?.departs?.slice(0, 16).replace("T", " ")} (${s.stops} stop${s.stops === 1 ? "" : "s"}, ${s.segments.map((g) => g.flight).join("/")})`).join("; ")}. Travelers: ${people.map((t) => `${t.givenName} ${t.familyName}`).join(", ")}. Refundable before departure: ${f.refundable === undefined ? "unknown" : f.refundable ? "yes" : "no"}. Total ${amount} ${currency}.`;
  const code = issue({ kind: "flight", session: a.session, amount, currency, summary, payload: { offerId: offer.id, passengers, names: people.map((t) => `${t.givenName} ${t.familyName}`), start: f.slices[0]?.segments[0]?.departs?.slice(0, 10), end: f.slices.at(-1)?.segments.at(-1)?.arrives?.slice(0, 10), title: f.slices.map((s) => `${s.from}-${s.to}`).join(" / ") } });
  return { summary, total: `${amount} ${currency}`, confirmWith: `CONFIRM ${code}`, validMinutes: 10, instruction: "Show the owner this summary and ask them to reply with the confirm text if they want it booked. You cannot confirm for them." };
}

export async function prepareHotel(a: { rateId: string; guests: string[]; specialRequests?: string; session: string }) {
  const q = await dx.createQuote(a.rateId);
  const amount = Number(q.total_amount), currency: string = q.total_currency;
  const limit = spendCheck(amount, currency); if (limit) return `REFUSED: ${limit}`;
  if (Array.isArray(q.available_payment_methods) && !q.available_payment_methods.includes("balance")) return "REFUSED: this rate cannot be paid from the Duffel balance. Choose another rate.";
  const people = a.guests.map((n) => getTraveler(n)); if (people.some((t) => !t)) return "REFUSED: every guest needs a saved profile (name, email, phone).";
  const lead = people[0]!;
  const cancel = q.cancellation_timeline ?? q.rate?.cancellation_timeline;
  const summary = `${q.accommodation?.name ?? "Hotel"}: ${q.check_in_date} to ${q.check_out_date}. Guests: ${people.map((t) => `${t!.givenName} ${t!.familyName}`).join(", ")}. ${q.due_at_accommodation_amount ? `Plus ${q.due_at_accommodation_amount} ${q.due_at_accommodation_currency ?? ""} payable at the hotel. ` : ""}Cancellation: ${cancel?.length ? JSON.stringify(cancel) : "see rate terms (not stated: treat as non-refundable)"}. Total ${amount} ${currency}.`;
  const code = issue({ kind: "hotel", session: a.session, amount, currency, summary, payload: { quoteId: q.id, phone: lead.phone, email: lead.email, guests: people.map((t) => ({ given_name: t!.givenName, family_name: t!.familyName, born_on: t!.bornOn })), requests: a.specialRequests, names: people.map((t) => `${t!.givenName} ${t!.familyName}`), title: q.accommodation?.name ?? "Hotel", start: q.check_in_date, end: q.check_out_date } });
  return { summary, total: `${amount} ${currency}`, confirmWith: `CONFIRM ${code}`, validMinutes: 10, instruction: "Show the owner this summary, including the cancellation terms, and ask them to reply with the confirm text. You cannot confirm for them." };
}

export function prepareCancelHotel(a: { tripId: string; session: string }) {
  const t = trips().find((x) => x.id === a.tripId);
  if (!t || t.kind !== "hotel" || t.status !== "booked") return "REFUSED: no active hotel booking with that id. (Flights cannot be cancelled by this assistant: ask the airline or the Duffel dashboard.)";
  const code = issue({ kind: "hotel_cancel", session: a.session, amount: 0, currency: t.currency, summary: `Cancel ${t.title} (${t.start} to ${t.end}), booked for ${t.amount} ${t.currency}. Refund depends on the rate's cancellation terms.`, payload: { tripId: t.id, providerId: t.providerId } });
  return { summary: `Cancel ${t.title} (${t.start} to ${t.end}). Refund depends on the cancellation terms.`, confirmWith: `CONFIRM ${code}`, validMinutes: 10 };
}

async function notify(subject: string, md: string) { const to = getSettings().ownerEmail; if (to) await sendMail({ to, subject, body: mdToHtml(md), html: true, kind: "report", ref: "travel", from: mailboxOf("travel-pa") }).catch((e) => audit({ type: "travel_mail_failed", error: String(e) })); }

/** Execute a prepared action. `userMessage` is the owner's literal message: it must contain "CONFIRM <code>". */
export async function confirm(a: { code: string; session: string; userMessage: string }): Promise<string> {
  const p = pending.get(a.code);
  if (!p || p.session !== a.session) return "REFUSED: no such pending request in this conversation.";
  if (p.expires < Date.now()) { pending.delete(a.code); return "REFUSED: that request expired. Prepare it again."; }
  if (!new RegExp(`\\bCONFIRM\\s+${a.code}\\b`, "i").test(a.userMessage)) return `REFUSED: the owner has not confirmed. They must type exactly "CONFIRM ${a.code}" themselves.`;
  pending.delete(a.code); // single use, even if the provider call fails
  const spend = spendCheck(p.amount, p.currency); if (spend && p.kind !== "hotel_cancel") return `REFUSED: ${spend}`;
  try {
    if (p.kind === "flight") {
      const offer = await dx.getOffer(p.payload.offerId);
      if (Number(offer.total_amount) > p.amount * 1.01 || offer.total_currency !== p.currency) return `REFUSED: the price changed to ${offer.total_amount} ${offer.total_currency} (was ${p.amount}). Nothing was booked: prepare it again.`;
      const o = await dx.createOrder(offer, p.payload.passengers);
      const t = addTrip({ kind: "flight", title: p.payload.title, start: p.payload.start, end: p.payload.end, reference: o.booking_reference, providerId: o.id, amount: p.amount, currency: p.currency, status: "booked", travelers: p.payload.names, details: p.summary });
      audit({ type: "travel_booked", kind: "flight", trip: t.id, amount: p.amount, currency: p.currency });
      await notify(`Booked: ${t.title} (${t.reference ?? t.id})`, `# Flight booked\n\nReference **${t.reference ?? "pending"}**\n\n${p.summary}\n\nTrip id ${t.id}.`);
      return `Booked. Airline reference ${t.reference ?? "(issued shortly)"}, trip ${t.id}. A confirmation email went to the owner.`;
    }
    if (p.kind === "hotel") {
      const b = await dx.bookStay({ quoteId: p.payload.quoteId, phone: p.payload.phone, email: p.payload.email, guests: p.payload.guests, requests: p.payload.requests });
      const t = addTrip({ kind: "hotel", title: p.payload.title, start: p.payload.start, end: p.payload.end, reference: b.reference, providerId: b.id, amount: p.amount, currency: p.currency, status: "booked", travelers: p.payload.names, details: p.summary });
      audit({ type: "travel_booked", kind: "hotel", trip: t.id, amount: p.amount, currency: p.currency });
      await notify(`Booked: ${t.title} (${t.reference ?? t.id})`, `# Hotel booked\n\nReference **${t.reference ?? "pending"}**\n\n${p.summary}\n\n${b.key_collection ? "Key collection: " + JSON.stringify(b.key_collection) + "\n\n" : ""}Trip id ${t.id}.`);
      return `Booked. Hotel reference ${t.reference ?? "(pending)"}, trip ${t.id}. A confirmation email went to the owner.`;
    }
    await dx.cancelStay(p.payload.providerId);
    const all = trips(), t = all.find((x) => x.id === p.payload.tripId); if (t) { t.status = "cancelled"; saveJson("trips", all); }
    audit({ type: "travel_cancelled", trip: p.payload.tripId }); await notify(`Cancelled: ${t?.title ?? p.payload.tripId}`, `# Hotel booking cancelled\n\n${p.summary}`);
    return "Cancellation requested. A confirmation email went to the owner.";
  } catch (e) { audit({ type: "travel_failed", kind: p.kind, error: String(e).slice(0, 200) }); return `FAILED: ${String((e as Error).message ?? e).slice(0, 300)}. Nothing was charged unless the provider says otherwise: check the trip list before retrying.`; }
}
