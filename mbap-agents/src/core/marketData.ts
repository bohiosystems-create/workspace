import { randomBytes } from "node:crypto";
import { loadJson, saveJson } from "./persist.js";
import { getAirport } from "../data/airports.js";
import { priceFor } from "./dailyPrice.js";

/**
 * Market observations recorded by the Market Researcher: airport fuel prices, benchmarks, commodities, FX.
 * Every point carries its source. Validation, unit conversion, trends and alert detection are CODE: the model never does the maths.
 */
export const KINDS = ["airport_price", "benchmark", "commodity", "fx", "other"] as const;
export const UNITS = ["USD/L", "USD/gal", "USD/bbl", "USD/MT", "USD/MMBtu", "%", "index", "rate"] as const;
export type Kind = (typeof KINDS)[number]; export type Unit = (typeof UNITS)[number];
export interface Point { id: string; kind: Kind; name: string; airport?: string; product?: string; value: number; unit: Unit; currency: string; observedDate: string; sourceName: string; sourceUrl: string; note?: string; recorded: string; suspect?: boolean; alerted?: boolean }

/** Plausible ranges (USD only). Outside = almost certainly a unit or parsing mistake. */
const RANGE: Partial<Record<Unit, [number, number]>> = { "USD/L": [0.2, 5], "USD/gal": [0.5, 12], "USD/bbl": [20, 300], "USD/MT": [200, 4000], "USD/MMBtu": [0.5, 60] };
const L_PER = { gal: 3.785411784, bbl: 158.987294928 };
const load = () => loadJson<Point[]>("market-data", []);
export const allPoints = load;

export function toUsdPerLitre(value: number, unit: Unit, densityKgPerL = 0.8): number | null {
  if (unit === "USD/L") return value; if (unit === "USD/gal") return value / L_PER.gal; if (unit === "USD/bbl") return value / L_PER.bbl; if (unit === "USD/MT") return value / (1000 / densityKgPerL);
  return null;
}
export function convert(value: number, from: Unit, to: Unit, densityKgPerL = 0.8): number | null {
  const l = toUsdPerLitre(value, from, densityKgPerL); if (l === null) return from === to ? value : null;
  if (to === "USD/L") return l; if (to === "USD/gal") return l * L_PER.gal; if (to === "USD/bbl") return l * L_PER.bbl; if (to === "USD/MT") return l * (1000 / densityKgPerL); return null;
}
export const seriesKey = (p: Pick<Point, "kind" | "name" | "airport" | "unit" | "currency" | "product">) => [p.kind, p.name, p.airport ?? "", p.product ?? "", p.unit, p.currency].join("|").toLowerCase();

export interface RecordInput { kind: Kind; name: string; airport?: string; product?: string; value: number; unit: Unit; currency?: string; observedDate: string; sourceName: string; sourceUrl: string; note?: string; confirmOutlier?: boolean }
export function recordPoint(i: RecordInput, now = new Date()): { ok: true; id: string; duplicate?: boolean; suspect?: boolean } | { ok: false; error: string } {
  const currency = (i.currency ?? "USD").toUpperCase();
  if (!Number.isFinite(i.value) || i.value <= 0 && !["%", "rate", "index"].includes(i.unit)) return { ok: false, error: "value must be a positive number" };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.observedDate)) return { ok: false, error: "observedDate must be YYYY-MM-DD" };
  if (i.observedDate > now.toISOString().slice(0, 10)) return { ok: false, error: "observedDate is in the future: record the date the price applies to, not a forecast" };
  if (now.getTime() - Date.parse(i.observedDate) > 400 * 864e5) return { ok: false, error: "observation is more than 400 days old" };
  let airport = i.airport;
  if (i.kind === "airport_price") { const a = airport ? getAirport(airport) : undefined; if (!a) return { ok: false, error: "airport_price needs a valid airport code (ICAO or IATA): use lookup_airport" }; airport = a.icao; }
  const r = currency === "USD" ? RANGE[i.unit] : undefined;
  if (r && (i.value < r[0] || i.value > r[1])) return { ok: false, error: `${i.value} ${i.unit} is outside the plausible range ${r[0]}-${r[1]}: check the unit (per litre, gallon, barrel or tonne) and the currency` };
  const p: Point = { id: "MD-" + randomBytes(3).toString("hex"), kind: i.kind, name: i.name.trim(), airport, product: i.product, value: i.value, unit: i.unit, currency, observedDate: i.observedDate, sourceName: i.sourceName, sourceUrl: i.sourceUrl, note: i.note, recorded: now.toISOString() };
  const all = load(), key = seriesKey(p);
  const dup = all.find((x) => seriesKey(x) === key && x.observedDate === p.observedDate && (x.sourceUrl === p.sourceUrl || x.value === p.value));
  if (dup) return { ok: true, id: dup.id, duplicate: true };
  const prev = all.filter((x) => seriesKey(x) === key && x.observedDate < p.observedDate).sort((a, b) => b.observedDate.localeCompare(a.observedDate))[0];
  if (prev && Math.abs(p.value / prev.value - 1) > 0.4 && !i.confirmOutlier) return { ok: false, error: `this is ${(100 * (p.value / prev.value - 1)).toFixed(0)}% away from the previous point (${prev.value} on ${prev.observedDate}). Re-read the source: if it is really correct, record again with confirmOutlier true` };
  if (prev && Math.abs(p.value / prev.value - 1) > 0.4) p.suspect = true;
  all.push(p); saveJson("market-data", all.slice(-20000));
  return { ok: true, id: p.id, suspect: p.suspect };
}

export interface Trend { name: string; kind: Kind; airport?: string; unit: Unit; currency: string; latest: { value: number; date: string; sourceUrl: string; sourceName: string }; points: number; change: Record<"7d" | "30d" | "90d", { abs: number; pct: number; from: string } | null>; min90?: number; max90?: number; direction: "up" | "down" | "flat" | "n/a" }
export function trends(filter: { name?: string; airport?: string; kind?: Kind } = {}, now = new Date()): Trend[] {
  const groups = new Map<string, Point[]>();
  for (const p of load()) { if (p.suspect) continue; if (filter.kind && p.kind !== filter.kind) continue; if (filter.airport && p.airport !== (getAirport(filter.airport)?.icao ?? filter.airport.toUpperCase())) continue; if (filter.name && !p.name.toLowerCase().includes(filter.name.toLowerCase())) continue; const k = seriesKey(p); groups.set(k, [...(groups.get(k) ?? []), p]); }
  const out: Trend[] = [];
  for (const pts of groups.values()) {
    pts.sort((a, b) => a.observedDate.localeCompare(b.observedDate)); const last = pts.at(-1)!;
    // Baseline = the nearest point at or before the window start, but not absurdly older than the window (a "7-day change" must never be a month-old comparison).
    const at = (days: number) => { const cut = new Date(Date.parse(last.observedDate) - days * 864e5).toISOString().slice(0, 10), oldest = new Date(Date.parse(last.observedDate) - (days * 2 + 3) * 864e5).toISOString().slice(0, 10); return [...pts].reverse().find((p) => p.observedDate <= cut && p.observedDate >= oldest && p !== last); };
    const ch = (days: number) => { const b = at(days); return b ? { abs: +(last.value - b.value).toFixed(4), pct: +(100 * (last.value / b.value - 1)).toFixed(2), from: b.observedDate } : null; };
    const win = pts.filter((p) => Date.parse(last.observedDate) - Date.parse(p.observedDate) <= 90 * 864e5).map((p) => p.value);
    const c30 = ch(30) ?? ch(7); const dir = !c30 ? "n/a" : c30.pct > 1 ? "up" : c30.pct < -1 ? "down" : "flat";
    out.push({ name: last.name, kind: last.kind, airport: last.airport, unit: last.unit, currency: last.currency, latest: { value: last.value, date: last.observedDate, sourceUrl: last.sourceUrl, sourceName: last.sourceName }, points: pts.length, change: { "7d": ch(7), "30d": ch(30), "90d": ch(90) }, min90: Math.min(...win), max90: Math.max(...win), direction: dir });
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || (a.airport ?? "").localeCompare(b.airport ?? ""));
}
export const history = (name: string, airport: string | undefined, days: number, now = new Date()) =>
  load().filter((p) => p.name.toLowerCase().includes(name.toLowerCase()) && (!airport || p.airport === (getAirport(airport)?.icao ?? airport.toUpperCase())) && now.getTime() - Date.parse(p.observedDate) <= days * 864e5).sort((a, b) => a.observedDate.localeCompare(b.observedDate)).map(({ observedDate, value, unit, currency, airport: ap, sourceUrl, suspect }) => ({ date: observedDate, value, unit, currency, airport: ap, sourceUrl, suspect }));

/** MBAP's own prices against what the market shows, all in USD per litre. */
export function mbapPosition(now = new Date()) {
  const rows = trends({}, now).filter((t) => (t.kind === "airport_price" || t.kind === "benchmark") && t.currency === "USD").map((t) => {
    const l = toUsdPerLitre(t.latest.value, t.unit); if (l === null) return null;
    const row = t.airport ? priceFor(t.airport, now) : null; // the same figures quotes use (today's price sheet), never a fixed model number
    return { series: t.airport ? `${t.name} @ ${t.airport}` : t.name, marketUsdPerLitre: +l.toFixed(4), asOf: t.latest.date, source: t.latest.sourceUrl, mbapSellUsdPerLitre: row?.sellUsdPerL ?? null, mbapCostUsdPerLitre: row?.costUsdPerL ?? null, vsMbapSell: row ? +(row.sellUsdPerL - l).toFixed(4) : null, vsMbapCost: row ? +(row.costUsdPerL - l).toFixed(4) : null, note30d: t.change["30d"]?.pct ?? null };
  }).filter(Boolean);
  return { comparisons: rows, reading: "vsMbapSell > 0 means our price on today's sheet is above that market figure. Only airports on the price sheet are compared; benchmarks are not into-plane prices." };
}

// ---- alerts: big moves since the previous observation
export const THRESHOLDS = () => ({ commodity: Number(process.env.MARKET_ALERT_COMMODITY_PCT ?? 4), benchmark: Number(process.env.MARKET_ALERT_BENCHMARK_PCT ?? 3), airport_price: Number(process.env.MARKET_ALERT_AIRPORT_PCT ?? 5), fx: 1.5, other: 10 });
export function pendingMoves(now = new Date()): { point: Point; prev: Point; pct: number }[] {
  const all = load(), out: { point: Point; prev: Point; pct: number }[] = [];
  for (const p of all) {
    if (p.alerted || p.suspect || now.getTime() - Date.parse(p.observedDate) > 7 * 864e5) continue; // only fresh moves; back-filled history never alerts
    const prev = all.filter((x) => seriesKey(x) === seriesKey(p) && x.observedDate < p.observedDate && !x.suspect).sort((a, b) => b.observedDate.localeCompare(a.observedDate))[0];
    if (!prev || Date.parse(p.observedDate) - Date.parse(prev.observedDate) > Number(process.env.MARKET_ALERT_MAX_GAP_DAYS ?? 15) * 864e5) continue; // a "move" is against a recent observation, not a months-old one
    const pct = 100 * (p.value / prev.value - 1);
    if (Math.abs(pct) >= THRESHOLDS()[p.kind]) out.push({ point: p, prev, pct });
  }
  return out;
}
export function markMovesAlerted(ids: string[]) { const all = load(); for (const p of all) if (ids.includes(p.id)) p.alerted = true; saveJson("market-data", all); }
