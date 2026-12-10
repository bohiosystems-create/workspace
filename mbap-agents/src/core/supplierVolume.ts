import { loadJson, saveJson } from "./persist.js";
import { audit } from "./audit.js";
import { utcDay } from "./clock.js";
import { costInUse, contractPrice, listQuotes, listSuppliers, quoteIsLive, type Supplier } from "./procurement.js";
import { countryOf, type Continent } from "../data/countries.js";
import { isTestQuote } from "./supplierGuard.js";
import { getSettings } from "./settings.js";
import type { Session } from "./types.js";

/**
 * Where our litres go, and which supplier to use for the next uplift.
 *
 * Many suppliers sit at many airports. The litres we bring to one supplier, worldwide or on one continent, are what win better prices
 * from it later. So the cheapest price on the day is not always the best pick: a supplier we already give a lot of work to can be worth
 * a little more per litre now. tellus RECOMMENDS; the owner always makes the final choice (chooseSupplier in logistics.ts).
 *
 * The money rules are code, and shown with every recommendation so the owner can check them:
 *  - volume counted: delivered uplifts (actual litres) plus booked ones (quoted litres), last 365 days, TEST orders never count;
 *  - leverage of a supplier (0 to 1) = 45% its share of our litres worldwide + 35% its share on this airport's continent
 *    + 20% the share of our airports where it is present;
 *  - a supplier with more than the concentration cap of a continent gets no more leverage (keep a second supplier alive);
 *  - leverage is worth at most maxPremiumUsdPerL per litre: the pick is the lowest "price minus leverage worth";
 *  - never a pick that costs more than maxPremiumUsdPerL above the cheapest, or leaves less than the absolute floor fee on the quote.
 */
export interface Policy { /** the most we would pay per litre above the cheapest supplier, for volume leverage (USD) */ maxPremiumUsdPerL: number; /** above this share of a continent's litres, a supplier gets no more leverage (0..1) */ maxShare: number; updated?: string }
interface Store { policy: Policy; /** litres done with a supplier before tellus tracked them (last 12 months, worldwide), entered by the owner */ baseline: Record<string, { litres: number; note?: string; updated: string }> }
const DEFAULT: Policy = { maxPremiumUsdPerL: 0.005, maxShare: 0.7 };
const st = (): Store => { const s = loadJson<Store>("supplier-volume", { policy: { ...DEFAULT }, baseline: {} }); s.policy = { ...DEFAULT, ...s.policy }; s.baseline ??= {}; return s; };
export const volumePolicy = (): Policy => st().policy;
const r4 = (n: number) => +n.toFixed(4), r0 = (n: number) => Math.round(n);

export function setVolumePolicy(p: { maxPremiumUsdPerL?: number; maxShare?: number }, actor: Session["actor"]["kind"], now = new Date()): string {
  if (actor !== "internal" && actor !== "system") return "REFUSED: owner only.";
  const s = st();
  if (p.maxPremiumUsdPerL !== undefined) { if (!(p.maxPremiumUsdPerL >= 0 && p.maxPremiumUsdPerL <= 0.05)) return "REFUSED: the premium must be between 0 and 0.05 USD per litre."; s.policy.maxPremiumUsdPerL = r4(p.maxPremiumUsdPerL); }
  if (p.maxShare !== undefined) { if (!(p.maxShare >= 0.3 && p.maxShare <= 1)) return "REFUSED: the concentration cap must be between 30% and 100%."; s.policy.maxShare = +p.maxShare.toFixed(2); }
  s.policy.updated = now.toISOString(); saveJson("supplier-volume", s); audit({ type: "supplier_volume_policy", ...s.policy });
  return `Saved: leverage worth up to ${s.policy.maxPremiumUsdPerL} USD/L, no extra leverage above ${Math.round(s.policy.maxShare * 100)}% of a continent.`;
}
export function setBaseline(supplierId: string, litres: number, note: string | undefined, actor: Session["actor"]["kind"], now = new Date()): string {
  if (actor !== "internal" && actor !== "system") return "REFUSED: owner only.";
  const sup = listSuppliers().find((x) => x.id === supplierId); if (!sup) return "REFUSED: unknown supplier.";
  if (!(litres >= 0 && litres <= 1e9)) return "REFUSED: litres must be between 0 and 1,000,000,000.";
  const s = st(); if (litres === 0) delete s.baseline[supplierId]; else s.baseline[supplierId] = { litres: r0(litres), note: note?.slice(0, 200), updated: now.toISOString() };
  saveJson("supplier-volume", s); audit({ type: "supplier_volume_baseline", supplierId, litres }); return `${sup.name}: ${r0(litres).toLocaleString("en-US")} L recorded as earlier volume.`;
}

// ---------------------------------------------------------------- volumes
interface JobLite { id: string; quoteId: string; status: string; updated: string; created: string; airport: string; quotedLitres: number; actualLitres?: number; details?: { litres?: number }; supplierId?: string }
export interface SupplierVolume { supplierId: string; name: string; deliveredL: number; bookedL: number; earlierL: number; totalL: number; share: number; byContinent: Partial<Record<Continent, number>>; byCountry: Record<string, number>; uplifts: number; airportsPresent: number }
export function supplierVolumes(now = new Date(), days = 365) {
  const since = new Date(now.getTime() - days * 864e5).toISOString(), s = st();
  const jobs = (loadJson<{ jobs: JobLite[] }>("logistics", { jobs: [] } as any).jobs ?? []).filter((j) => j.supplierId && j.status !== "cancelled" && (j.status === "fuelled" ? j.updated : j.created) >= since);
  const quotes = loadJson<{ quotes: any[] }>("quotes", { quotes: [] }).quotes, qOf = new Map(quotes.map((q) => [q.id, q]));
  const sups = listSuppliers(), served = servedAirportsLite(), acc = new Map<string, SupplierVolume>();
  const get = (id: string): SupplierVolume => { let v = acc.get(id); if (!v) { const x = sups.find((y) => y.id === id); v = { supplierId: id, name: x?.name ?? id, deliveredL: 0, bookedL: 0, earlierL: 0, totalL: 0, share: 0, byContinent: {}, byCountry: {}, uplifts: 0, airportsPresent: x ? x.airports.filter((a) => served.has(a)).length : 0 }; acc.set(id, v); } return v; };
  for (const j of jobs) {
    if (isTestQuote(qOf.get(j.quoteId))) continue; // test orders never count as business
    const v = get(j.supplierId!), done = j.status === "fuelled", l = done ? j.actualLitres ?? j.details?.litres ?? j.quotedLitres : j.details?.litres ?? j.quotedLitres; if (!(l > 0)) continue;
    if (done) v.deliveredL += l; else v.bookedL += l; v.uplifts++;
    const c = countryOf(j.airport); v.byContinent[c.continent] = (v.byContinent[c.continent] ?? 0) + l; v.byCountry[c.country] = (v.byCountry[c.country] ?? 0) + l;
  }
  for (const [id, b] of Object.entries(s.baseline)) get(id).earlierL += b.litres;
  for (const x of sups.filter((y) => (y.status === "incumbent" || y.status === "approved") && (y.category === "fuel_supply" || y.category === "depot_into_plane"))) get(x.id); // every cleared fuel supplier is listed, even at 0
  const list = [...acc.values()]; for (const v of list) v.totalL = v.deliveredL + v.bookedL + v.earlierL;
  const total = list.reduce((t, v) => t + v.totalL, 0), contTotals: Partial<Record<Continent, number>> = {};
  for (const v of list) { v.share = total ? +(v.totalL / total).toFixed(4) : 0; for (const [k, l] of Object.entries(v.byContinent)) contTotals[k as Continent] = (contTotals[k as Continent] ?? 0) + l!; }
  list.sort((a, b) => b.totalL - a.totalL || a.name.localeCompare(b.name));
  return { since: since.slice(0, 10), to: utcDay(now), totalL: total, continents: contTotals, suppliers: list, policy: s.policy };
}
const servedAirportsLite = (): Set<string> => new Set(getSettings().marketing.airports.map((a) => a.icao.toUpperCase())); // the airports we sell at (same list as quoting.servedAirports)

// ---------------------------------------------------------------- the recommendation
export interface Candidate { supplierId: string; name: string; costUsdPerL: number; basis: string; premiumUsdPerL: number; extraUsd: number; globalShare: number; continentShare: number; presence: number; leverage: number; leverageWorthUsdPerL: number; score: number; recommended: boolean; cheapest: boolean; allowed: boolean; reasons: string[] }
export interface Recommendation { icao: string; continent: Continent; litres: number; candidates: Candidate[]; recommended?: string; cheapest?: string; text: string; policy: Policy }
/** One price per cleared supplier at the airport (its lowest live, approved price; all-in, or fuel plus the depot and logistics costs in use). */
function candidatePrices(icao: string, now: Date): { sup: Supplier; cost: number; basis: string }[] {
  const I = icao.toUpperCase(), sups = listSuppliers().filter((x) => x.status === "incumbent" || x.status === "approved"), out: { sup: Supplier; cost: number; basis: string }[] = [];
  const extra = (() => { const d = costInUse("depot", I, now), l = costInUse("logistics", I, now); return { usd: (d?.usd ?? 0) + (l?.usd ?? 0), basis: [d && `depot ${d.usd}`, l && `logistics ${l.usd}`].filter(Boolean).join(" + ") }; })();
  for (const sup of sups) {
    const live = listQuotes({ supplierId: sup.id }).filter((q) => q.status === "open" && quoteIsLive(q, now) && (q.item === "all_in" || q.item === "fuel") && (q.airport === I || (!q.airport && sup.airports.includes(I))));
    const prefer = (item: "all_in" | "fuel") => { const xs = live.filter((q) => q.item === item), here = xs.filter((q) => q.airport === I); return [...(here.length ? here : xs)].sort((a, b) => a.usdPerLitre - b.usdPerLitre)[0]; };
    const a = prefer("all_in"), f = prefer("fuel");
    const allIn = a ? { cost: a.usdPerLitre, basis: `all-in quote ${a.id} (${a.receivedDate})` } : null, fuel = f ? { cost: +(f.usdPerLitre + extra.usd).toFixed(4), basis: `fuel quote ${f.id} (${f.receivedDate})${extra.basis ? ` + ${extra.basis}` : ""}` } : null;
    let best = [allIn, fuel].filter((x): x is { cost: number; basis: string } => !!x).sort((x, y) => x.cost - y.cost)[0];
    if (!best) { const c = contractPrice("all_in", I, now) ?? contractPrice("fuel", I, now); if (c?.supplierId === sup.id) best = { cost: c.usdPerLitre + (contractPrice("all_in", I, now) ? 0 : extra.usd), basis: c.source }; }
    if (best) out.push({ sup, cost: r4(best.cost), basis: best.basis });
  }
  return out;
}
export function recommendSupplier(icao: string, litres: number, o: { sellUsdPerL?: number } = {}, now = new Date()): Recommendation {
  const I = icao.toUpperCase(), cont = countryOf(I).continent, vol = supplierVolumes(now), pol = vol.policy, served = servedAirportsLite();
  const prices = candidatePrices(I, now), absFloor = getSettings().pricing.absoluteFloorUsdPerL ?? 0, contTotal = vol.continents[cont] ?? 0;
  if (!prices.length) return { icao: I, continent: cont, litres, candidates: [], policy: pol, text: `No cleared supplier has a live price at ${I}.` };
  const cheapest = Math.min(...prices.map((p) => p.cost));
  const cands: Candidate[] = prices.map(({ sup, cost, basis }) => {
    const v = vol.suppliers.find((x) => x.supplierId === sup.id), g = v?.share ?? 0, cs = contTotal ? (v?.byContinent[cont] ?? 0) / contTotal : 0, pres = served.size ? sup.airports.filter((a) => served.has(a)).length / served.size : 0;
    const capped = cs > pol.maxShare, lev = capped ? 0 : Math.min(1, 0.45 * g + 0.35 * (contTotal ? cs : g) + 0.2 * pres), worth = r4(pol.maxPremiumUsdPerL * lev), prem = r4(cost - cheapest), reasons: string[] = [];
    let allowed = true;
    if (prem > pol.maxPremiumUsdPerL + 1e-9) { allowed = false; reasons.push(`${prem.toFixed(4)} USD/L above the cheapest: more than the ${pol.maxPremiumUsdPerL} we would pay for volume`); }
    if (o.sellUsdPerL !== undefined && o.sellUsdPerL - cost < absFloor - 1e-9) { allowed = false; reasons.push(`leaves ${(o.sellUsdPerL - cost).toFixed(4)} USD/L on the quote, below the absolute floor fee ${absFloor}`); }
    if (v?.totalL) reasons.push(`${Math.round(g * 100)}% of our litres worldwide (${r0(v.totalL).toLocaleString("en-US")} L)${contTotal ? `, ${Math.round(cs * 100)}% of our litres in ${cont}` : ""}`); else reasons.push("no volume with us yet");
    if (pres) reasons.push(`present at ${sup.airports.filter((a) => served.has(a)).length} of our ${served.size} airports`);
    if (capped) reasons.push(`already over ${Math.round(pol.maxShare * 100)}% of our ${cont} volume: no extra weight, to keep a second supplier strong`);
    return { supplierId: sup.id, name: sup.name, costUsdPerL: cost, basis, premiumUsdPerL: prem, extraUsd: +(prem * litres).toFixed(2), globalShare: +g.toFixed(4), continentShare: +cs.toFixed(4), presence: +pres.toFixed(4), leverage: +lev.toFixed(4), leverageWorthUsdPerL: worth, score: r4(cost - worth), recommended: false, cheapest: Math.abs(cost - cheapest) < 1e-9, allowed, reasons };
  });
  const pool = cands.filter((c) => c.allowed), pick = [...(pool.length ? pool : cands)].sort((a, b) => a.score - b.score || a.costUsdPerL - b.costUsdPerL || b.globalShare - a.globalShare)[0];
  pick.recommended = true; cands.sort((a, b) => a.score - b.score || a.costUsdPerL - b.costUsdPerL);
  const cheap = cands.filter((c) => c.cheapest).sort((a, b) => b.leverage - a.leverage)[0];
  const text = cands.length === 1 ? `${pick.name} is the only supplier with a live price at ${I} (${pick.costUsdPerL} USD/L).`
    : pick.cheapest ? `Recommended: ${pick.name}, the cheapest at ${pick.costUsdPerL} USD/L${pick.leverage ? ` and ${Math.round(pick.globalShare * 100)}% of our volume` : ""}.`
    : `Recommended: ${pick.name} at ${pick.costUsdPerL} USD/L, ${pick.premiumUsdPerL.toFixed(4)} above ${cheap.name} (${pick.extraUsd.toLocaleString("en-US")} USD more on ${r0(litres).toLocaleString("en-US")} L), because ${pick.reasons[0]}. More litres to them now should bring their prices down later. Your call.`;
  return { icao: I, continent: cont, litres, candidates: cands, recommended: pick.supplierId, cheapest: cheap?.supplierId, text, policy: pol };
}
