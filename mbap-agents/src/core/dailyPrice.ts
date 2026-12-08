import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { getSettings } from "./settings.js";
import { addTask, currentPrice, listQuotes, listSuppliers, quoteIsLive, type Item, type Quote as SupQuote } from "./procurement.js";
import { getAirport } from "../data/airports.js";
import { standardMarkup, floorMarkup } from "./pricingModel.js";
import type { Session } from "./types.js";

/**
 * The CFO's daily price sheet, computed by code from the supplier prices Procurement collected:
 *   cost  = landed cost: what MBAP pays at that airport today. A supplier that delivers fuel onto the aircraft (item all_in) gives it in one price; otherwise fuel + each partner's quote (depot and into-plane, logistics), each from the best live price of a CLEARED supplier,
 *           else the current contract, else the company model (then the row is marked stale)
 *   sell  = cost + the fee of the quarter (a fixed USD per litre from the company model, plus a fee lift if the year runs behind plan)   (what the sales agent quotes)
 *   floor = cost + the lower of the floor in force (fixed overhead / projected litres + AI cost + insurance) and the fee; code refuses any price below it
 *   absolute floor = cost + 0.0006: only the owner can let a quote go there
 * A row whose fuel price was not confirmed today is stale: quotes still work but are flagged for the owner.
 * The owner can override a row's sell price or floor (never to or below cost).
 */
export interface Row { icao: string; city?: string; costUsdPerL: number; sellUsdPerL: number; floorUsdPerL: number; absoluteFloorUsdPerL: number; /** the earliest day a supplier price behind this row stops being valid */ validThrough?: string; basis: string; evidenceDate: string | null; stale: boolean; overridden?: boolean; supplierQuotes: string[]; changePct: number | null; note?: string }
export interface Sheet { date: string; computedAt: string; rows: Row[]; flags: string[] }
interface Store { current: Sheet | null; previous: Sheet | null; overrides: Record<string, { sell?: number; floor?: number; note?: string; date: string }> }
const st = (): Store => loadJson<Store>("daily-prices", { current: null, previous: null, overrides: {} });
const day = (d: Date) => d.toISOString().slice(0, 10);
const r3 = (n: number) => Math.ceil(n * 1000 - 1e-9) / 1000;
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

function cleared(now: Date) { const ids = new Set(listSuppliers().filter((x) => x.status === "incumbent" || x.status === "approved").map((x) => x.id)); return (q: SupQuote) => ids.has(q.supplierId) && quoteIsLive(q, now); }
/** Cost of one item at an airport, with where it came from. */
function itemCost(item: Item, icao: string, now: Date): { usd: number; basis: string; date: string | null; quoteId?: string } | null {
  const ok = cleared(now), sup = new Map(listSuppliers().map((x) => [x.id, x]));
  const qs = listQuotes({ item }).filter((q) => q.status === "open" && ok(q) && (q.airport === icao || (!q.airport && (!sup.get(q.supplierId)?.airports.length || sup.get(q.supplierId)!.airports.includes(icao)))));
  const here = qs.filter((q) => q.airport === icao), pool = here.length ? here : qs, best = [...pool].sort((a, b) => a.usdPerLitre - b.usdPerLitre)[0];
  if (best) return { usd: best.usdPerLitre, basis: `${item}: quote ${best.id} (${best.receivedDate})`, date: best.receivedDate, quoteId: best.id };
  const c = currentPrice(item, icao); if (!c) return null;
  return { usd: c.usdPerLitre, basis: `${item}: ${c.source}`, date: c.source.startsWith("contract") ? day(now) : null };
}

export function computeDailyPrices(now = new Date(), opts: { publish?: boolean } = {}): Sheet {
  const s = st(), p = getSettings().pricing, today = day(now), flags: string[] = [];
  const rows: Row[] = getSettings().marketing.airports.flatMap((x): Row[] => {
    const a = getAirport(x.icao); if (!a) return [];
    const allIn = itemCost("all_in", a.icao, now), fuel = allIn ?? itemCost("fuel", a.icao, now), depot = allIn ? null : itemCost("depot", a.icao, now), log = allIn ? null : itemCost("logistics", a.icao, now);
    if (!fuel || (!allIn && !depot)) { flags.push(`${a.icao}: no cost data for ${!fuel ? "fuel" : "depot"}`); return []; }
    const cost = +(fuel.usd + (depot?.usd ?? 0) + (log?.usd ?? 0)).toFixed(4), parts = [fuel, ...(depot ? [depot] : []), ...(log ? [log] : [])];
    const evidence = fuel.date, fresh = !!evidence && days(evidence, today) <= p.quoteMaxAgeDays;
    const fee = standardMarkup(now), floorFee = floorMarkup(now);
    let sell = r3(cost + fee), floor = r3(cost + floorFee); const absFloor = +(cost + p.absoluteFloorUsdPerL).toFixed(4);
    const validThrough = parts.flatMap((x) => (x.quoteId ? [listQuotes({}).find((y) => y.id === x.quoteId)?.validUntil] : [])).filter((v): v is string => !!v).sort()[0];
    const ov = s.overrides[a.icao]; let overridden = false;
    if (ov && ov.date >= today) { if (ov.sell && ov.sell > cost) { sell = ov.sell; overridden = true; } if (ov.floor && ov.floor > cost) { floor = ov.floor; overridden = true; } }
    if (floor > sell) sell = floor;
    const prev = s.current?.rows.find((r) => r.icao === a.icao), change = prev ? +(((cost - prev.costUsdPerL) / prev.costUsdPerL) * 100).toFixed(2) : null;
    if (change !== null && Math.abs(change) >= p.spikePct) flags.push(`${a.icao}: cost moved ${change > 0 ? "+" : ""}${change}% since the last sheet`);
    if (!fresh) flags.push(`${a.icao}: fuel price not confirmed today (${fuel.basis})`);
    return [{ icao: a.icao, city: x.city, costUsdPerL: cost, sellUsdPerL: sell, floorUsdPerL: floor, absoluteFloorUsdPerL: absFloor, validThrough, basis: parts.map((x) => x.basis).join("; "), evidenceDate: evidence, stale: !fresh, overridden: overridden || undefined, supplierQuotes: parts.flatMap((x) => (x.quoteId ? [x.quoteId] : [])), changePct: change }];
  });
  const sheet: Sheet = { date: today, computedAt: now.toISOString(), rows, flags };
  if (opts.publish !== false) { if (s.current && s.current.date !== today) s.previous = s.current; s.current = sheet; saveJson("daily-prices", s); audit({ type: "daily_prices", date: today, airports: rows.length, stale: rows.filter((r) => r.stale).length, flags: flags.length }); }
  return sheet;
}
/** Today's published row for an airport; a row from an earlier day is returned marked stale. */
export function priceFor(icao: string, now = new Date()): Row | null {
  const sh = st().current, r = sh?.rows.find((x) => x.icao === icao.toUpperCase()); if (!sh || !r) return null;
  return sh.date === day(now) ? r : { ...r, stale: true, note: `last sheet is from ${sh.date}` };
}
export const currentSheet = () => st().current;
/** Scheduler: a fresh sheet once a day, so quotes never run on yesterday's sheet just because nobody pressed Recalculate. */
export async function dailySheetIfDue(now = new Date()): Promise<void> { if (st().current?.date !== day(now)) computeDailyPrices(now); }
/** Owner only: pin a sell price and/or floor for an airport for today. Never to or below cost. */
export function overrideRow(icao: string, o: { sell?: number; floor?: number; note?: string }, actor: Session["actor"]["kind"], now = new Date()): string {
  if (actor !== "internal") return "REFUSED: only the owner can override the daily prices.";
  const r = priceFor(icao, now); if (!r) return "REFUSED: no price row for that airport today: compute the sheet first.";
  for (const v of [o.sell, o.floor]) if (v !== undefined && !(v > r.costUsdPerL)) return "REFUSED: a price or floor at or below cost is never allowed.";
  if (o.sell !== undefined && o.floor !== undefined && o.floor > o.sell) return "REFUSED: the floor cannot be above the selling price.";
  for (const v of [o.sell, o.floor]) if (v !== undefined && Math.abs(Math.round(v * 10_000) / 10_000 - v) > 1e-9) return "REFUSED: a price per litre has at most 4 decimals.";
  const s = st(); s.overrides[icao.toUpperCase()] = { ...o, date: day(now) }; saveJson("daily-prices", s); computeDailyPrices(now); audit({ type: "daily_price_override", icao: icao.toUpperCase(), ...o }); return `${icao.toUpperCase()} updated for today.`;
}
/** Human attention: big cost moves, rows with no fresh price. One task a day. */
export async function raiseFlags(sheet: Sheet, now = new Date()) {
  const moves = sheet.flags.filter((f) => f.includes("cost moved"));
  if (moves.length) await addTask({ kind: "decision", title: `Fuel cost moved sharply on ${moves.length} airport(s) (${sheet.date})`, details: `${moves.join("\n")}\nSelling prices and floors were recalculated. Check the Prices tab before quotes go out.`, urgency: "high" }, now);
}
export function sheetText(sheet: Sheet | null, internal = true): string {
  if (!sheet) return "No price sheet yet.";
  return [`Prices for ${sheet.date} (USD per litre)`, ...sheet.rows.map((r) => `${r.icao}${r.city ? " " + r.city : ""}: sell ${r.sellUsdPerL.toFixed(3)}${internal ? `, floor ${r.floorUsdPerL.toFixed(3)}, cost ${r.costUsdPerL.toFixed(3)}` : ""}${r.stale ? " (not confirmed today)" : ""}`)].join("\n");
}
