import { utcDay } from "./clock.js";
import { ceilingFor } from "../data/ceilings.js";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { sendMail } from "./mail.js";
import { mailboxOf } from "./mailboxes.js";
import { getSettings } from "./settings.js";
import { isSuppressed } from "./outreach.js";
import { looksLikePnl } from "./pnlGuard.js";
import { blockSupplierMail } from "./supplierGuard.js";
import { convert } from "./marketData.js";
import { invoices } from "../data/store.js";
import { PRICING } from "../knowledge/pricing.js";
import type { Session } from "./types.js";

/**
 * Procurement: suppliers, contracts, quotes, negotiations, supplier messages and the human decision queue.
 * The agent researches, asks, challenges and recommends. CODE decides what it may do:
 *  - it can never commit MBAP: awards, supplier changes and new counterparties wait for a human (tasks),
 *  - it can only write to suppliers the owner has cleared (status approved or incumbent), never to addresses it found online,
 *  - contact details of cleared suppliers can only be changed by the owner,
 *  - MBAP's costs, margins, target prices and other suppliers' names never leave in a message.
 * All prices are USD per litre.
 */
export const ITEMS = ["fuel", "depot", "logistics", "all_in", "other"] as const; export type Item = (typeof ITEMS)[number];
export const CATEGORIES = ["fuel_supply", "depot_into_plane", "logistics", "other"] as const;
export type SupplierStatus = "incumbent" | "approved" | "prospect" | "blocked";
export interface Supplier { id: string; name: string; category: (typeof CATEGORIES)[number]; country: string; airports: string[]; contactName?: string; email?: string; phone?: string; status: SupplierStatus; sourceUrl?: string; notes: string; created: string; lastContacted?: string }
export interface Contract { id: string; supplierId: string; item: Item; airport?: string; usdPerLitre: number; startDate: string; endDate?: string; status: "active" | "ended"; notes?: string; fromQuote?: string }
export interface Quote { id: string; supplierId: string; item: Item; airport?: string; usdPerLitre: number; original: { value: number; unit: string }; terms?: string; validUntil?: string; receivedDate: string; /** UTC timestamp of when it was recorded */ receivedAt?: string; source: "email" | "web" | "call" | "tender" | "contract"; sourceUrl?: string; status: "open" | "superseded" | "awarded" | "rejected" | "pending_approval" | "declined"; /** the line of the supplier's mail the figure came from */ evidence?: string; decided?: { at: string; approve: boolean } }
export interface Round { ts: string; direction: "out" | "in"; summary: string; usdPerLitre?: number }
export interface Negotiation { id: string; supplierId: string; item: Item; airport?: string; opened: string; status: "open" | "awaiting_supplier" | "awaiting_human" | "stalled" | "agreed" | "closed_no_deal"; /** confidential: never put in a message */ targetUsdPerLitre?: number; rounds: Round[] }
export interface Task { id: string; kind: "award" | "price_increase" | "new_supplier" | "contract_expiry" | "decision" | "help"; title: string; details: string; urgency: "normal" | "high" | "urgent"; supplierId?: string; quoteId?: string; contractId?: string; savingsUsdYear?: number; termEnd?: string; status: "open" | "approved" | "rejected"; created: string; resolved?: string; note?: string; used?: boolean }
export type MsgKind = "rfq" | "challenge" | "counter" | "followup" | "clarification" | "acceptance" | "price_update";
export interface Msg { id: string; supplierId: string; to: string; kind: MsgKind; subject: string; body: string; item?: Item; negotiationId?: string; quoteId?: string; created: string; status: "pending" | "sent" | "rejected"; resolved?: string }
interface Store { n: Record<string, number>; suppliers: Supplier[]; contracts: Contract[]; quotes: Quote[]; negotiations: Negotiation[]; tasks: Task[]; messages: Msg[] }

const empty = (): Store => ({ n: {}, suppliers: [], contracts: [], quotes: [], negotiations: [], tasks: [], messages: [] });
const st = (): Store => ({ ...empty(), ...loadJson<Store>("procurement", empty()) });
const save = (s: Store) => saveJson("procurement", s);
const nid = (s: Store, p: string) => `${p}-${String((s.n[p] = (s.n[p] ?? 0) + 1)).padStart(4, "0")}`;
const day = utcDay; // the one clock (clock.ts)
const daysBetween = (a: string, b: string) => Math.floor((Date.parse(b) - Date.parse(a)) / 864e5);
const norm = (x: string) => x.trim().toLowerCase().replace(/\s+/g, " ");
const RANGE: Record<Item, [number, number]> = { fuel: [0.3, 3], depot: [0.003, 0.5], logistics: [0.003, 0.5], all_in: [0.3, 3], other: [0.0005, 3] };
const sameScope = (a: { item: Item; airport?: string }, b: { item: Item; airport?: string }) => a.item === b.item && (a.airport ?? "") === (b.airport ?? "");

// ---------------------------------------------------------------- suppliers
export const listSuppliers = (status?: SupplierStatus) => st().suppliers.filter((x) => !status || x.status === status);
export const getSupplier = (id: string) => st().suppliers.find((x) => x.id === id);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Anyone (the agent, from web research) can add a PROSPECT. It cannot be contacted until the owner clears it. Cleared suppliers' contacts only change by the owner. */
/** Add airports to a supplier on file (from a contract the owner uploaded). Returns the airports that were new. */
export function addSupplierAirports(id: string, icaos: string[]): string[] {
  const s = st(), sup = s.suppliers.find((x) => x.id === id); if (!sup) return [];
  const add = [...new Set(icaos.map((a) => a.trim().toUpperCase()).filter((a) => /^[A-Z]{4}$/.test(a) && !sup.airports.includes(a)))];
  if (add.length) { sup.airports.push(...add); save(s); } return add;
}
export function saveSupplier(i: { name: string; category: Supplier["category"]; country: string; airports?: string[]; contactName?: string; email?: string; phone?: string; sourceUrl?: string; notes?: string }, actor: Session["actor"]["kind"], now = new Date()): { ok: true; id: string; created: boolean; note?: string } | { ok: false; error: string } {
  if (actor === "external") return { ok: false, error: "not available in customer conversations" };
  if (i.email && !EMAIL.test(i.email)) return { ok: false, error: "invalid email address" };
  const s = st(); const hit = s.suppliers.find((x) => norm(x.name) === norm(i.name) && norm(x.country) === norm(i.country));
  if (hit) {
    let note: string | undefined;
    const sensitive = hit.status !== "prospect"; // cleared (or blocked) counterparties: contact details are the owner's to change
    if ((i.email || i.phone || i.contactName) && sensitive && actor !== "internal") note = "contact details of a cleared supplier can only be changed by the owner: ignored";
    else { hit.contactName = i.contactName ?? hit.contactName; hit.email = i.email?.toLowerCase() ?? hit.email; hit.phone = i.phone ?? hit.phone; }
    hit.airports = [...new Set([...hit.airports, ...(i.airports ?? []).map((a) => a.toUpperCase())])]; hit.sourceUrl = i.sourceUrl ?? hit.sourceUrl; if (i.notes) hit.notes = (hit.notes ? hit.notes + " | " : "") + i.notes.slice(0, 300);
    save(s); return { ok: true, id: hit.id, created: false, note };
  }
  const aps = (i.airports ?? []).map((a) => a.trim().toUpperCase()).filter((a) => /^[A-Z]{4}$/.test(a));
  if (!aps.length) return { ok: false, error: "list the airports (ICAO codes, e.g. HKJK) this supplier serves: its prices count only there" };
  const sup: Supplier = { id: nid(s, "S"), name: i.name.trim(), category: i.category, country: i.country.trim(), airports: aps, contactName: i.contactName, email: i.email?.toLowerCase(), phone: i.phone, status: "prospect", sourceUrl: i.sourceUrl, notes: (i.notes ?? "").slice(0, 400), created: day(now) };
  s.suppliers.push(sup); save(s); audit({ type: "supplier_saved", id: sup.id, name: sup.name }); return { ok: true, id: sup.id, created: true };
}
export function setSupplierStatus(id: string, status: SupplierStatus, actor: Session["actor"]["kind"]): string {
  if (actor !== "internal") return "REFUSED: only the owner can clear, block or change the status of a supplier.";
  const s = st(), x = s.suppliers.find((y) => y.id === id); if (!x) return "REFUSED: unknown supplier.";
  const was = x.status; x.status = status; save(s); audit({ type: "supplier_status", id, status }); if (was !== status) void refreshSheet(); return `${x.name} (${id}) is now ${status}.`;
}

// ---------------------------------------------------------------- contracts and current price
export const listContracts = (activeOnly = true) => st().contracts.filter((c) => !activeOnly || c.status === "active");
export function addContract(i: { supplierId: string; item: Item; airport?: string; usdPerLitre: number; startDate: string; endDate?: string; notes?: string }, actor: Session["actor"]["kind"], now = new Date()): string {
  if (actor !== "internal") return "REFUSED: only the owner can record a contract.";
  const s = st(), sup = s.suppliers.find((x) => x.id === i.supplierId); if (!sup) return "REFUSED: unknown supplier.";
  const [lo, hi] = RANGE[i.item]; if (!(i.usdPerLitre >= lo && i.usdPerLitre <= hi)) return `REFUSED: ${i.usdPerLitre} USD/L is outside the plausible range for ${i.item} (${lo} to ${hi}).`;
  if (i.endDate && i.endDate < i.startDate) return "REFUSED: the end date is before the start date.";
  for (const c of s.contracts) if (c.status === "active" && c.supplierId === i.supplierId && sameScope(c, i)) { c.status = "ended"; c.endDate = c.endDate && c.endDate < day(now) ? c.endDate : day(now); }
  const c: Contract = { id: nid(s, "C"), supplierId: i.supplierId, item: i.item, airport: i.airport?.toUpperCase(), usdPerLitre: i.usdPerLitre, startDate: i.startDate, endDate: i.endDate, status: "active", notes: i.notes };
  s.contracts.push(c); if (sup.status === "approved" || sup.status === "prospect") sup.status = "incumbent"; save(s); audit({ type: "contract_added", id: c.id, supplierId: c.supplierId }); void refreshSheet(now);
  return `Recorded contract ${c.id}: ${sup.name}, ${c.item}${c.airport ? " @ " + c.airport : ""}, ${c.usdPerLitre} USD/L.`;
}
/** What the CONTRACT (or, without one, the company model) says an item costs. Only for contract comparisons (price gaps, award savings): what is actually used is costInUse. */
export function contractPrice(item: Item, airport?: string, now = new Date()): { usdPerLitre: number; source: string; supplierId?: string; contractId?: string } | null {
  const today = day(now), act = listContracts().filter((c) => c.item === item && c.startDate <= today && (!c.endDate || c.endDate >= today)), a = airport?.toUpperCase();
  const c = (a ? act.find((x) => x.airport === a) : undefined) ?? act.find((x) => !x.airport);
  if (c) return { usdPerLitre: c.usdPerLitre, source: `contract ${c.id}`, supplierId: c.supplierId, contractId: c.id };
  if (item === "fuel") return { usdPerLitre: PRICING.partner.price, source: "company pricing model (partner price, no contract recorded)" };
  if (item === "depot") return { usdPerLitre: PRICING.depotIntoPlane, source: "company pricing model (depot and into-plane, no contract recorded)" };
  return null;
}
export interface CostInUse { usd: number; basis: string; date: string | null; quoteId?: string; supplierId?: string; contractId?: string }
/**
 * THE price lookup: what one item costs MBAP at an airport right now. The price sheet, quotes, the approval cards and the price-increase checks all use this.
 * Order: the lowest live, approved price from a cleared supplier at that airport (a price sent without an airport counts only at the airports on that
 * supplier's record), else the contract in force today, else the company model. Prices waiting for approval, expired or from a blocked supplier never count.
 */
export function costInUse(item: Item, icao?: string, now = new Date()): CostInUse | null {
  const s = st(), a = icao?.toUpperCase();
  if (a) {
    const ok = new Set(s.suppliers.filter((x) => x.status === "incumbent" || x.status === "approved").map((x) => x.id)), sup = new Map(s.suppliers.map((x) => [x.id, x]));
    const qs = s.quotes.filter((q) => q.item === item && q.status === "open" && ok.has(q.supplierId) && quoteIsLive(q, now) && (q.airport === a || (!q.airport && !!sup.get(q.supplierId)?.airports.includes(a))));
    const here = qs.filter((q) => q.airport === a), pool = here.length ? here : qs, best = [...pool].sort((x, y) => x.usdPerLitre - y.usdPerLitre)[0];
    if (best) return { usd: best.usdPerLitre, basis: `${item}: quote ${best.id} (${best.receivedDate})`, date: best.receivedDate, quoteId: best.id, supplierId: best.supplierId };
  }
  const c = contractPrice(item, a, now); if (!c) return null;
  return { usd: c.usdPerLitre, basis: `${item}: ${c.source}`, date: c.contractId ? day(now) : null, supplierId: c.supplierId, contractId: c.contractId };
}
/** costInUse in the older shape. */
export function currentPrice(item: Item, airport?: string, now = new Date()): { usdPerLitre: number; source: string; supplierId?: string; contractId?: string } | null {
  const c = costInUse(item, airport, now); return c ? { usdPerLitre: c.usd, source: c.basis.replace(/^\w+: /, ""), supplierId: c.supplierId, contractId: c.contractId } : null;
}
/** After any change to what prices are used (approval, owner-entered price, supplier cleared or blocked, contract): the price sheet is recomputed at once, so quotes never run on yesterday's figures. */
async function refreshSheet(now = new Date()) { try { const D = await import("./dailyPrice.js"); await D.raiseFlags(D.computeDailyPrices(now), now); } catch (e) { audit({ type: "price_sheet_refresh_failed", error: String(e).slice(0, 100) }); } }

// ---------------------------------------------------------------- quotes
export const listQuotes = (f: { supplierId?: string; item?: Item; status?: Quote["status"] } = {}) => st().quotes.filter((q) => (!f.supplierId || q.supplierId === f.supplierId) && (!f.item || q.item === f.item) && (!f.status || q.status === f.status));
export const quoteIsLive = (q: Quote, now = new Date()) => q.status === "open" && (q.validUntil ? q.validUntil >= day(now) : daysBetween(q.receivedDate, day(now)) <= 7);
export interface QuoteInput { /** waits for the owner before it is used (default: yes unless the owner entered it) */ needsApproval?: boolean; evidence?: string; supplierId: string; item: Item; airport?: string; value: number; unit: "USD/L" | "USD/gal" | "USD/bbl" | "USD/MT"; currency?: string; receivedDate: string; validUntil?: string; terms?: string; source: Quote["source"]; sourceUrl?: string }

export async function recordQuote(i: QuoteInput, actor: Session["actor"]["kind"], now = new Date()): Promise<{ ok: true; id: string; usdPerLitre: number; duplicate?: boolean; pending?: boolean; vsCurrent: { current: number; diff: number; pct: number } | null; escalated?: string } | { ok: false; error: string }> {
  if (actor === "external") return { ok: false, error: "not available in customer conversations" };
  const s = st(), sup = s.suppliers.find((x) => x.id === i.supplierId); if (!sup) return { ok: false, error: "unknown supplier: save_supplier first" };
  if ((i.currency ?? "USD").toUpperCase() !== "USD") return { ok: false, error: "only USD quotes can be recorded: ask the human (involve_human) to convert other currencies" };
  if (i.source === "web" && !i.sourceUrl) return { ok: false, error: "a quote from a web page needs its source URL" };
  if (i.receivedDate > day(now)) return { ok: false, error: "the received date is in the future" };
  if (daysBetween(i.receivedDate, day(now)) > 120) return { ok: false, error: "quotes older than 120 days are not recorded" };
  if (i.validUntil && i.validUntil < i.receivedDate) return { ok: false, error: "valid-until is before the received date" };
  const usd = convert(i.value, i.unit, "USD/L"); if (usd === null || !Number.isFinite(usd)) return { ok: false, error: "cannot convert that unit" };
  const price = +usd.toFixed(5), [lo, hi] = RANGE[i.item];
  if (!(price >= lo && price <= hi)) return { ok: false, error: `${price} USD/L is outside the plausible range for ${i.item} (${lo} to ${hi}): check the unit and the figure with the supplier` };
  const dup = s.quotes.find((q) => q.supplierId === i.supplierId && sameScope(q, i) && q.usdPerLitre === price && q.receivedDate === i.receivedDate);
  if (dup) return { ok: true, id: dup.id, usdPerLitre: price, duplicate: true, vsCurrent: null };
  const cur0 = currentPrice(i.item, i.airport, now), vs0 = cur0 ? { current: cur0.usdPerLitre, diff: +(price - cur0.usdPerLitre).toFixed(5), pct: +(((price - cur0.usdPerLitre) / cur0.usdPerLitre) * 100).toFixed(2) } : null;
  if (i.needsApproval ?? actor !== "internal") { // every new supplier price waits for the owner: nothing is priced from it until he approves it in the Prices tab
    for (const q of s.quotes) if (q.status === "pending_approval" && q.supplierId === i.supplierId && sameScope(q, i)) q.status = "superseded"; // only the newest waits
    const q: Quote = { id: nid(s, "Q"), supplierId: i.supplierId, item: i.item, airport: i.airport?.toUpperCase(), usdPerLitre: price, original: { value: i.value, unit: i.unit }, terms: i.terms?.slice(0, 300), validUntil: i.validUntil, receivedDate: i.receivedDate, receivedAt: now.toISOString(), source: i.source, sourceUrl: i.sourceUrl, status: "pending_approval", evidence: i.evidence?.slice(0, 300) };
    s.quotes.push(q); save(s); audit({ type: "quote_pending_approval", id: q.id, supplierId: q.supplierId, usdPerLitre: price }); return { ok: true, id: q.id, usdPerLitre: price, vsCurrent: vs0, pending: true };
  }
  for (const q of s.quotes) if (q.status === "open" && q.supplierId === i.supplierId && sameScope(q, i)) q.status = "superseded";
  const q: Quote = { id: nid(s, "Q"), supplierId: i.supplierId, item: i.item, airport: i.airport?.toUpperCase(), usdPerLitre: price, original: { value: i.value, unit: i.unit }, terms: i.terms?.slice(0, 300), validUntil: i.validUntil, receivedDate: i.receivedDate, receivedAt: now.toISOString(), source: i.source, sourceUrl: i.sourceUrl, status: "open" };
  s.quotes.push(q); save(s); audit({ type: "quote_recorded", id: q.id, supplierId: q.supplierId, usdPerLitre: price });
  await refreshSheet(now);
  const cur = cur0, vs = vs0; // compared with what was in use BEFORE this price
  let escalated: string | undefined;
  if (vs && cur?.supplierId === i.supplierId && vs.pct > 0.5) { // the incumbent is asking for MORE: a human decides, always
    const t = await addTask({ kind: "price_increase", title: `${sup.name} quotes ${price} USD/L for ${i.item}, up from ${cur.usdPerLitre}`, details: `Incumbent ${sup.name} (${sup.id}) quoted ${price} USD/L on ${i.receivedDate} against the current ${cur.usdPerLitre} USD/L (${vs.pct}% more). Quote ${q.id}. Decide whether to push back, accept, or tender the business.`, urgency: "high", supplierId: sup.id, quoteId: q.id }, now);
    escalated = t.id;
  }
  return { ok: true, id: q.id, usdPerLitre: price, vsCurrent: vs, escalated };
}

/** The owner takes back a price that went live automatically: it is set aside and the price it replaced is used again. */
export async function undoAutoPrice(id: string, actor: Session["actor"]["kind"], now = new Date()): Promise<string> {
  if (actor !== "internal") return "REFUSED: only the owner can undo a price.";
  const s = st(), q = s.quotes.find((x) => x.id.toUpperCase() === id.trim().toUpperCase()), d = q?.decided as any;
  if (!q || q.status !== "open" || !d?.auto) return `REFUSED: ${id} is not a price that went live automatically.`;
  q.status = "declined"; d.undone = now.toISOString();
  for (const x of s.quotes) if ((d.replaced ?? []).includes(x.id) && x.status === "superseded") x.status = "open";
  save(s); audit({ type: "supplier_price_undone", id: q.id }); await refreshSheet(now);
  const sup = s.suppliers.find((x) => x.id === q.supplierId); return `${q.id} undone: ${sup?.name ?? q.supplierId} ${q.airport ?? ""} ${q.usdPerLitre} USD/L is no longer used${(d.replaced ?? []).length ? "; the earlier price is back" : ""}.`;
}
/**
 * The anchor for automatic prices: this supplier's last price for the same item and airport that a person set (the owner approved or
 * entered it), never one that went live automatically. Automatic changes are measured
 * from here, so a run of small steps cannot walk the price far: each one is checked against the same owner-set price. Null: none yet.
 */
export function ownerAnchorPrice(id: string): number | null {
  const s = st(), q = s.quotes.find((x) => x.id === id); if (!q) return null;
  const prev = s.quotes.filter((x) => x.id !== id && x.supplierId === q.supplierId && sameScope(x, q) && (x.status === "open" || x.status === "superseded" || x.status === "awarded") && !(x.decided as any)?.auto).sort((a, b) => (a.receivedAt ?? a.receivedDate).localeCompare(b.receivedAt ?? b.receivedDate)).pop();
  return prev ? prev.usdPerLitre : null;
}
/** How many prices from this supplier went live automatically on this UTC day (still live or not: an undone one still counts). */
export function autoAppliedToday(supplierId: string, now = new Date()): number {
  const d = day(now); return st().quotes.filter((x) => x.supplierId === supplierId && (x.decided as any)?.auto && String(x.decided!.at).slice(0, 10) === d).length;
}
/** The latest price in use per supplier, airport and item (for the Documents section). */
export function latestPrices(now = new Date()) { const s = st(), ok = new Set(s.suppliers.filter((x) => x.status === "incumbent" || x.status === "approved").map((x) => x.id)); return s.quotes.filter((q) => ok.has(q.supplierId) && quoteIsLive(q, now)).map((q) => ({ id: q.id, supplier: s.suppliers.find((x) => x.id === q.supplierId)?.name ?? q.supplierId, airport: q.airport ?? null, item: q.item, usdPerLitre: q.usdPerLitre, receivedDate: q.receivedDate, validUntil: q.validUntil ?? null, source: q.source, auto: !!(q.decided as any)?.auto, inUse: !!q.airport && costInUse(q.item, q.airport, now)?.quoteId === q.id })).sort((a, b) => (a.airport ?? "").localeCompare(b.airport ?? "") || a.item.localeCompare(b.item) || a.usdPerLitre - b.usdPerLitre); }
/** Supplier prices waiting for the owner, newest first, with the current price they would replace. */
export function pendingPrices() { const s = st(); return s.quotes.filter((q) => q.status === "pending_approval").map((q) => { const cur = currentPrice(q.item, q.airport); return { ...q, usedNowBasis: cur?.source ?? null, supplier: s.suppliers.find((x) => x.id === q.supplierId)?.name ?? q.supplierId, current: cur?.usdPerLitre ?? null, pct: cur ? +(((q.usdPerLitre - cur.usdPerLitre) / cur.usdPerLitre) * 100).toFixed(2) : null }; }).reverse(); }
/** The owner approves or declines one supplier price. Approved: it replaces that supplier's earlier price for the same item and airport and enters the price sheet. */
export async function decidePrice(id: string, approve: boolean, actor: Session["actor"]["kind"], now = new Date(), auto = false): Promise<string> {
  if (actor !== "internal") return "REFUSED: only the owner approves supplier prices.";
  const s = st(), q = s.quotes.find((x) => x.id.toUpperCase() === id.toUpperCase()); if (!q || q.status !== "pending_approval") return `REFUSED: no price ${id} is waiting for approval.`;
  const sup = s.suppliers.find((x) => x.id === q.supplierId);
  if (approve && q.validUntil && q.validUntil < day(now)) return `REFUSED: ${q.id} expired on ${q.validUntil}. Decline it and ask ${sup?.name ?? "the supplier"} for a current price.`;
  if (approve) { const newer = s.quotes.find((x) => x.status === "open" && x.supplierId === q.supplierId && sameScope(x, q) && x.receivedDate > q.receivedDate); if (newer) return `REFUSED: a newer price from ${sup?.name ?? "this supplier"} (${newer.id}, ${newer.receivedDate}, ${newer.usdPerLitre} USD/L) is already in use. Decline ${q.id}.`; }
  if (!approve) { q.status = "declined"; q.decided = { at: now.toISOString(), approve: false }; save(s); audit({ type: "supplier_price_declined", id: q.id }); return `${q.id} declined: ${sup?.name ?? q.supplierId} ${q.airport ?? ""} ${q.usdPerLitre} USD/L is not used.`; }
  const cur = currentPrice(q.item, q.airport, now);
  const replaced: string[] = []; for (const x of s.quotes) if (x.status === "open" && x.supplierId === q.supplierId && sameScope(x, q)) { x.status = "superseded"; replaced.push(x.id); }
  q.status = "open"; q.decided = { at: now.toISOString(), approve: true, ...(auto ? { auto: true, replaced } : {}) } as any; save(s); audit({ type: "supplier_price_approved", id: q.id, usdPerLitre: q.usdPerLitre });
  if (cur && cur.supplierId === q.supplierId && q.usdPerLitre > cur.usdPerLitre * 1.005) await addTask({ kind: "price_increase", title: `${sup?.name} raised ${q.item} to ${q.usdPerLitre} USD/L from ${cur.usdPerLitre}`, details: `You approved ${q.id}. Decide whether to push back or tender the business.`, urgency: "normal", supplierId: q.supplierId, quoteId: q.id } as any, now);
  await refreshSheet(now);
  return `${q.id} approved: ${sup?.name ?? q.supplierId} ${q.airport ?? ""} ${q.item} ${q.usdPerLitre} USD/L is now used.`;
}

// ---------------------------------------------------------------- savings
export function monthlyLitres(now = new Date()): number {
  const from = day(new Date(now.getTime() - 90 * 864e5)); let l = 0;
  for (const v of invoices.values()) if (v.status !== "draft" && v.currency === "USD" && v.issued && v.issued >= from && v.issued <= day(now)) l += v.litres;
  return Math.round(l / 3);
}
export interface Gap { item: Item; airport?: string; current: number | null; currentSource: string | null; best: { quoteId: string; supplierId: string; supplier: string; usdPerLitre: number; validUntil?: string } | null; gapUsdPerLitre: number | null; savingsUsdYear: number | null; liveQuotes: number }
export function priceGaps(now = new Date()): { monthlyLitres: number; gaps: Gap[]; totalSavingsUsdYear: number; note?: string } {
  const s = st(), litres = monthlyLitres(now), live = s.quotes.filter((q) => quoteIsLive(q, now) && s.suppliers.find((x) => x.id === q.supplierId)?.status !== "blocked");
  const keys = new Map<string, { item: Item; airport?: string }>(); for (const it of ["fuel", "depot", "logistics"] as Item[]) keys.set(it + "|", { item: it });
  for (const q of live) keys.set(`${q.item}|${q.airport ?? ""}`, { item: q.item, airport: q.airport });
  const gaps: Gap[] = [];
  for (const k of keys.values()) {
    const cur = contractPrice(k.item, k.airport, now), qs = live.filter((q) => sameScope(q, k)).sort((a, b) => a.usdPerLitre - b.usdPerLitre), b = qs[0];
    const gap = cur && b ? +(cur.usdPerLitre - b.usdPerLitre).toFixed(5) : null;
    gaps.push({ ...k, current: cur?.usdPerLitre ?? null, currentSource: cur?.source ?? null, best: b ? { quoteId: b.id, supplierId: b.supplierId, supplier: s.suppliers.find((x) => x.id === b.supplierId)?.name ?? b.supplierId, usdPerLitre: b.usdPerLitre, validUntil: b.validUntil } : null, gapUsdPerLitre: gap, savingsUsdYear: gap !== null && gap > 0 && litres ? Math.round(gap * litres * 12) : gap !== null && gap <= 0 ? 0 : null, liveQuotes: qs.length });
  }
  gaps.sort((a, b) => (b.savingsUsdYear ?? -1) - (a.savingsUsdYear ?? -1));
  return { monthlyLitres: litres, gaps, totalSavingsUsdYear: gaps.reduce((t, g) => t + (g.savingsUsdYear ?? 0), 0), note: litres ? undefined : "No issued invoices in the last 90 days: annual savings cannot be sized. Gaps are shown per litre." };
}
export function contractsEnding(days: number, now = new Date()) { const lim = day(new Date(now.getTime() + days * 864e5)); return listContracts().filter((c) => c.endDate && c.endDate <= lim).map((c) => ({ ...c, daysLeft: daysBetween(day(now), c.endDate!) })); }

// ---------------------------------------------------------------- negotiations
export const listNegotiations = (openOnly = false) => st().negotiations.filter((n) => !openOnly || !["agreed", "closed_no_deal"].includes(n.status));
export function openNegotiation(i: { supplierId: string; item: Item; airport?: string; targetUsdPerLitre?: number }, now = new Date()): { ok: true; id: string; existing?: boolean } | { ok: false; error: string } {
  const s = st(); if (!s.suppliers.some((x) => x.id === i.supplierId)) return { ok: false, error: "unknown supplier" };
  const ex = s.negotiations.find((n) => n.supplierId === i.supplierId && sameScope(n, i) && !["agreed", "closed_no_deal"].includes(n.status));
  if (ex) { if (i.targetUsdPerLitre) { ex.targetUsdPerLitre = i.targetUsdPerLitre; save(s); } return { ok: true, id: ex.id, existing: true }; }
  const n: Negotiation = { id: nid(s, "N"), supplierId: i.supplierId, item: i.item, airport: i.airport?.toUpperCase(), opened: day(now), status: "open", targetUsdPerLitre: i.targetUsdPerLitre, rounds: [] };
  s.negotiations.push(n); save(s); return { ok: true, id: n.id };
}
export function logRound(id: string, r: { direction: "in" | "out"; summary: string; usdPerLitre?: number }, now = new Date()): string {
  const s = st(), n = s.negotiations.find((x) => x.id === id); if (!n) return "REFUSED: unknown negotiation.";
  n.rounds.push({ ts: now.toISOString(), direction: r.direction, summary: r.summary.slice(0, 500), usdPerLitre: r.usdPerLitre }); if (r.direction === "in" && n.status === "awaiting_supplier") n.status = "open"; save(s); return `Logged round ${n.rounds.length} on ${id}.`;
}
/** The agent can park or stop a negotiation. Only an approved award (a human decision) can mark one agreed. */
export function setNegotiationStatus(id: string, status: "open" | "awaiting_supplier" | "awaiting_human" | "stalled" | "closed_no_deal"): string {
  const s = st(), n = s.negotiations.find((x) => x.id === id); if (!n) return "REFUSED: unknown negotiation.";
  if (n.status === "agreed") return "REFUSED: that negotiation is already agreed."; n.status = status; save(s); return `${id} is now ${status}.`;
}

// ---------------------------------------------------------------- human tasks
export const listTasks = (status?: Task["status"]) => st().tasks.filter((t) => !status || t.status === status);
export async function addTask(i: Omit<Task, "id" | "status" | "created">, now = new Date()): Promise<{ id: string; isNew: boolean }> {
  const s = st(), dup = s.tasks.find((t) => t.status === "open" && t.kind === i.kind && t.supplierId === i.supplierId && t.quoteId === i.quoteId && t.contractId === i.contractId);
  if (dup) return { id: dup.id, isNew: false };
  const t: Task = { ...i, id: nid(s, "T"), status: "open", created: day(now) }; s.tasks.push(t); save(s); audit({ type: "procurement_task", id: t.id, kind: t.kind, urgency: t.urgency });
  const to = getSettings().ownerEmail;
  if (to && (t.urgency === "high" || t.urgency === "urgent")) {
    try { await sendMail({ to, subject: `MBAP procurement needs you: ${t.title}`.slice(0, 160), body: `${t.details}\n\nDecide in the control panel (Procurement tab) or tell the Procurement agent your decision.`, kind: "procurement", ref: t.id, from: mailboxOf("procurement"), gate: { audience: "owner" } }); } catch (e) { audit({ type: "procurement_notify_failed", id: t.id, error: String(e).slice(0, 120) }); }
  }
  return { id: t.id, isNew: true };
}

export function recommendAward(i: { quoteId: string; rationale: string; contractEnd?: string }, now = new Date()): Promise<{ id: string; isNew: boolean }> | string {
  const s = st(), q = s.quotes.find((x) => x.id === i.quoteId); if (!q) return "REFUSED: unknown quote.";
  if (!quoteIsLive(q, now)) return "REFUSED: that quote is no longer live (expired, superseded or already decided): ask the supplier to re-confirm it first.";
  const sup = s.suppliers.find((x) => x.id === q.supplierId)!;
  if (sup.status !== "approved" && sup.status !== "incumbent") return `REFUSED: ${sup.name} is ${sup.status}: the owner must clear this supplier first (involve_human, kind new_supplier).`;
  const cur = contractPrice(q.item, q.airport, now), litres = monthlyLitres(now), save$ = cur && litres ? Math.round((cur.usdPerLitre - q.usdPerLitre) * litres * 12) : undefined;
  const big = save$ !== undefined && Math.abs(save$) >= getSettings().procurement.escalateSavingsUsdYear;
  return addTask({ kind: "award", title: `Award ${q.item}${q.airport ? " @ " + q.airport : ""} to ${sup.name} at ${q.usdPerLitre} USD/L`, details: `Quote ${q.id} from ${sup.name} (${sup.id}): ${q.usdPerLitre} USD/L${q.terms ? ", terms: " + q.terms : ""}${q.validUntil ? ", valid until " + q.validUntil : ""}. Current: ${cur ? cur.usdPerLitre + " USD/L (" + cur.source + ")" : "none recorded"}. ${save$ !== undefined ? `Estimated saving ${save$} USD a year on ${litres} L a month.` : "Savings cannot be sized (no recent invoices or no current price)."}\nAgent's rationale: ${i.rationale.slice(0, 600)}\nApproving records the new contract price; nothing is signed or ordered by the agent.`, urgency: big ? "high" : "normal", supplierId: sup.id, quoteId: q.id, savingsUsdYear: save$, termEnd: i.contractEnd }, now);
}

export function resolveTask(id: string, approve: boolean, note: string | undefined, actor: Session["actor"]["kind"], now = new Date()): string {
  if (actor !== "internal") return "REFUSED: only the owner decides.";
  const s = st(), t = s.tasks.find((x) => x.id === id); if (!t) return "REFUSED: unknown task."; if (t.status !== "open") return `REFUSED: ${id} is already ${t.status}.`;
  t.status = approve ? "approved" : "rejected"; t.resolved = day(now); t.note = note?.slice(0, 300); let effect = "";
  if (t.kind === "new_supplier" && t.supplierId) { const x = s.suppliers.find((y) => y.id === t.supplierId); if (x) { x.status = approve ? "approved" : "blocked"; effect = ` ${x.name} is now ${x.status}.`; } }
  if (t.kind === "award" && t.quoteId) {
    const q = s.quotes.find((x) => x.id === t.quoteId);
    if (q && approve) {
      if (q.status !== "open") { t.status = "open"; t.resolved = undefined; return `REFUSED: quote ${q.id} is ${q.status}: ask for a fresh quote and a new recommendation.`; }
      for (const c of s.contracts) if (c.status === "active" && c.item === q.item && (c.airport ?? "") === (q.airport ?? "")) { c.status = "ended"; c.endDate = day(now); }
      const c: Contract = { id: nid(s, "C"), supplierId: q.supplierId, item: q.item, airport: q.airport, usdPerLitre: q.usdPerLitre, startDate: day(now), endDate: t.termEnd, status: "active", fromQuote: q.id, notes: "awarded on owner approval " + t.id };
      s.contracts.push(c); q.status = "awarded"; const sup = s.suppliers.find((x) => x.id === q.supplierId); if (sup) sup.status = "incumbent";
      for (const n of s.negotiations) if (n.supplierId === q.supplierId && sameScope(n, q) && !["agreed", "closed_no_deal"].includes(n.status)) n.status = "agreed";
      effect = ` Contract ${c.id} recorded at ${c.usdPerLitre} USD/L. The agent may now send the acceptance (it is not sent by this approval).`;
    } else if (q && !approve) { q.status = "rejected"; effect = ` Quote ${q.id} rejected.`; }
  }
  save(s); audit({ type: "procurement_task_resolved", id, approve }); return `${id} ${t.status}.${effect}`;
}

// ---------------------------------------------------------------- messages to suppliers
const COMMIT = /\b(we (hereby )?(accept|agree|confirm|award)|we will (buy|purchase|order|sign)|(deal|agreed|confirmed|accepted)[.!]|order (is )?placed|purchase order|binding|we (are )?pleased to award)\b/i;
const LEAK = new RegExp(`${PRICING.buyCost.toFixed(3)}|buy cost|our margin|cost price|walk[- ]?away|our target|budget ceiling`, "i");
const num = (n: number) => [n.toFixed(2), n.toFixed(3), n.toFixed(4)].map((x) => x.replace(".", "\\.")).join("|");

export function checkMessage(a: { supplierId: string; kind: MsgKind; subject: string; body: string; item?: Item; negotiationId?: string; quoteId?: string }, actor: Session["actor"]["kind"], now = new Date(), approving = false): string | null {
  if (actor !== "internal" && actor !== "system") return "only the owner or the scheduled procurement job can write to suppliers";
  const s = st(), sup = s.suppliers.find((x) => x.id === a.supplierId); if (!sup) return "unknown supplier";
  if (sup.status === "blocked") return `${sup.name} is blocked`;
  if (sup.status === "prospect") return `${sup.name} has not been cleared by the owner (sanctions, KYC, reputation): ask for clearance with involve_human, kind new_supplier. Prospects are never contacted`;
  if (!sup.email) return `no email address on file for ${sup.name}: the owner must add one`;
  if (isSuppressed(sup.email)) return "that address asked not to be contacted";
  if (a.subject.trim().length < 3 || a.body.trim().length < 40) return "subject or body too short";
  if (a.body.length > 2500) return "message too long: keep it short and specific";
  if (LEAK.test(a.subject + " " + a.body)) return "the message mentions MBAP's internal costs, margins or negotiating limits, which are never shared: rewrite without them";
  if (looksLikePnl(a.subject + "\n" + a.body)) return "the message contains P&L lines";
  const n = a.negotiationId ? s.negotiations.find((x) => x.id === a.negotiationId) : s.negotiations.find((x) => x.supplierId === a.supplierId && a.item && x.item === a.item && !["agreed", "closed_no_deal"].includes(x.status));
  if (n?.targetUsdPerLitre && new RegExp(`(^|[^0-9.])(${num(n.targetUsdPerLitre)})(?![0-9])`).test(a.body + " " + a.subject)) return "the message states MBAP's target price: never reveal it, ask the supplier for their best price instead";
  for (const o of s.suppliers) if (o.id !== sup.id && o.name.length >= 4 && new RegExp(`\\b${o.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(a.subject + " " + a.body)) return `the message names another supplier (${o.name}): refer to "another offer" without naming anyone`;
  if (a.kind === "acceptance") {
    const t = s.tasks.find((x) => x.kind === "award" && x.status === "approved" && x.supplierId === a.supplierId && x.quoteId === a.quoteId && (!x.used || approving));
    if (!a.quoteId || !t) return "an acceptance can only follow an award the owner approved for this supplier and quote";
  } else if (COMMIT.test(a.subject + " " + a.body)) return "the message commits MBAP (accept, agree, confirm, award, order). Only an acceptance after the owner's approval may do that: ask for the supplier's best and final offer instead";
  if (!approving) {
    const cfg = getSettings().procurement, today = day(now), mine = s.messages.filter((m) => m.supplierId === a.supplierId && m.status !== "rejected");
    if (a.kind === "price_update" && mine.some((m) => m.kind === "price_update" && m.created === today)) return "today's price request was already made to this supplier";
    if (a.kind !== "price_update" && s.messages.filter((m) => m.created.startsWith(today) && m.status !== "rejected" && m.kind !== "price_update").length >= cfg.dailyCap) return `today's cap of ${cfg.dailyCap} supplier messages is reached: continue tomorrow`;
    const every = a.kind === "rfq" ? cfg.rfqEveryDays : a.kind === "challenge" ? cfg.challengeEveryDays : 0, same = mine.filter((m) => m.kind === a.kind && (!a.item || m.item === a.item)).at(-1);
    if (every && same && daysBetween(same.created, today) < every) return `a ${a.kind} was already sent on ${same.created}: wait ${every} days between ${a.kind}s`;
    const last = mine.at(-1); if (a.kind === "followup" && last && daysBetween(last.created, today) < 3) return "wait at least 3 days before following up";
    if (mine.some((m) => m.status === "pending" && m.kind === a.kind && (!a.item || m.item === a.item))) return "a similar message to this supplier is already waiting for the owner's approval";
  }
  return null;
}
const FOOT = "\n\n--\nMBAP Procurement, Dubai";
async function deliver(m: Msg, s: Store, now: Date) {
  const sup = s.suppliers.find((x) => x.id === m.supplierId)!, owner = getSettings().ownerEmail || undefined;
  if (blockSupplierMail(m.quoteId, `procurement_${m.kind}`, sup.email ?? "")) { m.status = "rejected"; m.resolved = now.toISOString(); return; }
  await sendMail({ to: sup.email!, subject: m.subject, body: m.body + FOOT, kind: "procurement", ref: m.id, from: mailboxOf("procurement") ?? owner, bcc: owner ? [owner] : undefined, gate: { audience: "supplier", quoteId: m.quoteId } });
  m.status = "sent"; m.resolved = now.toISOString(); sup.lastContacted = day(now);
  if (m.kind === "acceptance") { const t = s.tasks.find((x) => x.kind === "award" && x.status === "approved" && x.supplierId === m.supplierId && x.quoteId === m.quoteId); if (t) t.used = true; }
  const n = s.negotiations.find((x) => x.id === m.negotiationId); if (n) { n.rounds.push({ ts: now.toISOString(), direction: "out", summary: `${m.kind}: ${m.subject}`.slice(0, 200) }); if (n.status !== "agreed") n.status = "awaiting_supplier"; }
}
export async function submitSupplierMessage(a: { supplierId: string; kind: MsgKind; subject: string; body: string; item?: Item; negotiationId?: string; quoteId?: string; /** code-written reminder the owner switched on (late-price chase): goes without a second approval */ ownerSwitchedOn?: boolean }, actor: Session["actor"]["kind"], now = new Date()): Promise<string> {
  const bad = checkMessage(a, actor, now); if (bad) return `REFUSED: ${bad}.`;
  const s = st(), sup = s.suppliers.find((x) => x.id === a.supplierId)!;
  let neg = a.negotiationId; if (!neg && a.item && a.kind !== "acceptance") { const n = s.negotiations.find((x) => x.supplierId === a.supplierId && x.item === a.item && !["agreed", "closed_no_deal"].includes(x.status)); if (n) neg = n.id; else { const r = openNegotiation({ supplierId: a.supplierId, item: a.item }, now); if (r.ok) { neg = r.id; } } }
  const s2 = st(), m: Msg = { id: nid(s2, "M"), supplierId: a.supplierId, to: sup.email!, kind: a.kind, subject: a.subject.trim(), body: a.body.trim(), item: a.item, negotiationId: neg, quoteId: a.quoteId, created: day(now), status: "pending" };
  s2.messages.push(m);
  if (getSettings().procurement.autoSend || (a.kind === "price_update" && getSettings().pricing.requestAutoSend) || (a.ownerSwitchedOn === true && actor === "system")) { await deliver(m, s2, now); save(s2); audit({ type: "supplier_message_sent", id: m.id, supplierId: m.supplierId, kind: m.kind }); return `Sent ${m.kind} ${m.id} to ${sup.name}.`; }
  save(s2); audit({ type: "supplier_message_queued", id: m.id, supplierId: m.supplierId, kind: m.kind });
  return `Draft ${m.id} (${m.kind} to ${sup.name}) saved for the owner's approval in the Procurement tab. It has NOT been sent.`;
}
export const pendingMessages = () => st().messages.filter((m) => m.status === "pending");
export async function resolveMessage(id: string, approve: boolean, now = new Date()): Promise<string> {
  const s = st(), m = s.messages.find((x) => x.id === id && x.status === "pending"); if (!m) throw new Error("message not found or already handled");
  if (!approve) { m.status = "rejected"; m.resolved = now.toISOString(); save(s); return "rejected"; }
  const bad = checkMessage(m, "internal", now, true); if (bad) throw new Error(bad);
  await deliver(m, s, now); save(s); audit({ type: "supplier_message_sent", id: m.id, supplierId: m.supplierId, kind: m.kind }); return "sent";
}

// ---------------------------------------------------------------- what to do today (computed in code, handed to the agent)
export function dailyPlan(now = new Date()) {
  const s = st(), cfg = getSettings().procurement, today = day(now);
  const cleared = s.suppliers.filter((x) => (x.status === "incumbent" || x.status === "approved") && x.email);
  const lastMsg = (sid: string, kind: MsgKind) => s.messages.filter((m) => m.supplierId === sid && m.kind === kind && m.status !== "rejected").at(-1)?.created;
  const due = (sid: string, kind: MsgKind, every: number) => { const l = lastMsg(sid, kind); return !l || daysBetween(l, today) >= every; };
  const incumbents = new Set(listContracts().map((c) => c.supplierId));
  return {
    date: today,
    challengeDue: cleared.filter((x) => incumbents.has(x.id) && due(x.id, "challenge", cfg.challengeEveryDays)).map((x) => ({ id: x.id, name: x.name, contracts: listContracts().filter((c) => c.supplierId === x.id).map((c) => ({ item: c.item, airport: c.airport, usdPerLitre: c.usdPerLitre })) })),
    rfqDue: cleared.filter((x) => due(x.id, "rfq", cfg.rfqEveryDays)).map((x) => ({ id: x.id, name: x.name, status: x.status, category: x.category })),
    priceUpdateDue: getSettings().pricing.requestDaily ? cleared.filter((x) => !s.messages.some((m) => m.supplierId === x.id && m.kind === "price_update" && m.created === today && m.status !== "rejected")).map((x) => ({ id: x.id, name: x.name })) : [],
    awaitingReply: s.negotiations.filter((n) => n.status === "awaiting_supplier" && n.rounds.length && daysBetween(n.rounds.at(-1)!.ts.slice(0, 10), today) >= 3).map((n) => ({ negotiationId: n.id, supplierId: n.supplierId, item: n.item, lastRound: n.rounds.at(-1)!.ts.slice(0, 10) })),
    acceptancesToSend: s.tasks.filter((t) => t.kind === "award" && t.status === "approved" && !t.used).map((t) => ({ taskId: t.id, supplierId: t.supplierId, quoteId: t.quoteId })),
    contractsEnding: contractsEnding(cfg.expiryWarnDays, now), expiredQuotes: s.quotes.filter((q) => q.status === "open" && !quoteIsLive(q, now)).length,
    prospectsAwaitingClearance: s.suppliers.filter((x) => x.status === "prospect").length, openTasks: s.tasks.filter((t) => t.status === "open").length, pendingMessages: s.messages.filter((m) => m.status === "pending").length,
  };
}
/** Contracts about to end with no live negotiation get a human task, created by code (not left to the model). */
export async function flagExpiries(now = new Date()): Promise<number> {
  let n = 0; const s = st();
  for (const c of contractsEnding(getSettings().procurement.expiryWarnDays, now)) {
    if (s.negotiations.some((x) => x.supplierId === c.supplierId && x.item === c.item && !["agreed", "closed_no_deal"].includes(x.status))) continue;
    const sup = s.suppliers.find((x) => x.id === c.supplierId);
    const r = await addTask({ kind: "contract_expiry", title: `Contract ${c.id} with ${sup?.name ?? c.supplierId} ends ${c.endDate} (${c.daysLeft} days)`, details: `${c.item}${c.airport ? " @ " + c.airport : ""} at ${c.usdPerLitre} USD/L. No negotiation is open. Decide: renew, renegotiate (the agent will gather quotes) or tender.`, urgency: c.daysLeft <= 30 ? "high" : "normal", supplierId: c.supplierId, contractId: c.id }, now);
    if (r.isNew) n++;
  }
  return n;
}
export const procurementSummary = (now = new Date()) => { const s = st(); return { suppliers: s.suppliers, contracts: s.contracts.filter((c) => c.status === "active"), quotes: s.quotes.filter((q) => quoteIsLive(q, now)), negotiations: s.negotiations.filter((n) => !["agreed", "closed_no_deal"].includes(n.status)), tasks: s.tasks.filter((t) => t.status === "open"), messages: s.messages.filter((m) => m.status === "pending"), gaps: priceGaps(now) }; };

// ---------------------------------------------------------------- the daily price request (templated by code: it commits MBAP to nothing and says nothing about costs)
const dayName = utcDay;
/** Suppliers are asked to confirm any government price or ceiling at the airports we serve: the owner approves what the agent may then apply. */
const ceilAsk = (icaos: string[]) => { const c = icaos.map((i) => ceilingFor(i)).filter(Boolean); return c.length ? `\n\nGovernment-regulated price: for ${c.map((x) => `${x!.place} (${x!.icao})`).join(", ")}, please confirm whether a regulated Jet A-1 price or ceiling currently applies, the figure and currency, and the date it took effect. If it changed recently, please send the order or notice.` : `\n\nGovernment-regulated price: if a government price or ceiling applies to Jet A-1 at any of these airports, please tell us the figure, the currency and the date it took effect.`; };
export function priceRequestText(supplierId: string, now = new Date()): { subject: string; body: string } | null {
  const sup = getSupplier(supplierId); if (!sup) return null;
  const served = getSettings().marketing.airports, mine = sup.airports.length ? served.filter((x) => sup.airports.includes(x.icao)) : served, scope = mine.length ? mine : served;
  const items = sup.category === "depot_into_plane" ? "your into-plane and depot service charge" : sup.category === "logistics" ? "your logistics charge" : "your delivered Jet A-1 price and your into-plane charge, where you provide it";
  return { subject: `Price update request, ${dayName(now)}: Jet A-1`, body: `Good morning,\n\nPlease send us today's prices (${dayName(now)}) for ${items}, in USD per litre, for these airports:\n\n${scope.map((x) => `- ${x.city ?? x.icao} (${x.icao})`).join("\n")}${ceilAsk(scope.map((x) => x.icao))}\n\nFor each price please state: the airport, the price per litre in USD (or the unit you use), what it includes, the date until which it holds, and the payment terms. If a price is unchanged, please say so. If you do not supply an airport on the list, just tell us.\n\nThank you.` };
}
/** One templated request per cleared supplier per day. Returns what happened for each. */
export async function sendPriceRequests(now = new Date()): Promise<{ sent: number; queued: number; refused: string[] }> {
  const out = { sent: 0, queued: 0, refused: [] as string[] };
  if (!getSettings().pricing.requestDaily) return out;
  for (const x of dailyPlan(now).priceUpdateDue) {
    const t = priceRequestText(x.id, now); if (!t) continue;
    const r = await submitSupplierMessage({ supplierId: x.id, kind: "price_update", subject: t.subject, body: t.body }, "system", now);
    if (r.startsWith("Sent")) out.sent++; else if (r.startsWith("Draft")) out.queued++; else out.refused.push(`${x.name}: ${r.slice(0, 120)}`);
  }
  return out;
}
/** Suppliers asked today who have not yet given a price today. */
export function awaitingPrices(now = new Date()): { id: string; name: string }[] {
  const s = st(), today = day(now);
  return s.messages.filter((m) => m.kind === "price_update" && m.created === today && m.status === "sent").map((m) => m.supplierId).filter((id, i, a) => a.indexOf(id) === i)
    .filter((id) => !s.quotes.some((q) => q.supplierId === id && q.receivedDate === today)).map((id) => ({ id, name: s.suppliers.find((x) => x.id === id)?.name ?? id }));
}
