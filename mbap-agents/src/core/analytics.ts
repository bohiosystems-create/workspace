import { loadJson } from "./persist.js";
import { utcDay } from "./clock.js";
import { isTestQuote } from "./supplierGuard.js";
import { standardMarkup } from "./pricingModel.js";
import type { Quote } from "./quoting.js";
import type { Job } from "./logistics.js";
import type { Booking } from "./bookings.js";

/**
 * tellus Analytics. All dates are UTC days (clock.ts).
 *  RFQs: client requests (quotations), counted on the day they arrived; revisions of one request and TEST quotes are not counted (TEST optional).
 *  Fulfilled: requests whose fuel was delivered (logistics job "fuelled"), counted on the delivery day, as are revenue, litres and fees.
 *  Revenue: the invoice on the metered litres (or price x litres delivered when no final invoice yet).
 *  Fee: (our price - our cost per litre on the sheet when it was priced) x litres delivered. "Collected" = the client's payment is confirmed.
 */
export type Group = "day" | "week" | "month" | "year";
export interface Bucket { key: string; rfqs: number; fulfilled: number; revenueUsd: number; litres: number; feesUsd: number; feesCollectedUsd: number; avgFeeUsdPerL: number | null; avgUpliftL: number | null }
const addDay = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const keyOf = (d: string, g: Group) => g === "year" ? d.slice(0, 4) : g === "month" ? d.slice(0, 7) : g === "week" ? addDay(d, -((new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7)) : d;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function analytics(o: { from?: string; to?: string; group?: Group; includeTest?: boolean }, now = new Date()) {
  const g: Group = ["day", "week", "month", "year"].includes(o.group as string) ? o.group! : "day", ok = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const quotes = loadJson<{ quotes: Quote[] }>("quotes", { quotes: [] }).quotes, jobs = loadJson<{ jobs: Job[] }>("logistics", { jobs: [] } as any).jobs ?? [], books = loadJson<{ list: Booking[] }>("bookings", { list: [] } as any).list ?? [];
  const counted = (q?: Quote) => !!q && (o.includeTest || !isTestQuote(q));
  const rfqs = quotes.filter((q) => !q.revisionOf && counted(q)).map((q) => ({ day: utcDay(new Date(q.created)) }));
  const byId = new Map(quotes.map((q) => [q.id, q]));
  const deliveries = jobs.filter((j) => j.status === "fuelled" && counted(byId.get(j.quoteId))).map((j) => {
    const q = byId.get(j.quoteId)!, b = books.find((x) => x.quoteId === j.quoteId), litres = j.actualLitres ?? b?.meteredLitres ?? j.quotedLitres;
    const price = b?.priceUsdPerL ?? q.priceUsdPerL ?? 0, cost = q.costUsdPerL ?? (q.standardUsdPerL !== undefined ? q.standardUsdPerL - standardMarkup(q.validUntil ?? utcDay(new Date(q.created))) : price);
    const at = [...j.events].reverse().find((e) => /^fuelled/.test(e.text))?.ts ?? j.updated, fee = Math.max(0, price - cost) * litres;
    return { day: utcDay(new Date(at)), litres, revenue: b?.finalInvoiceUsd ?? price * litres, fee, paid: !!b?.paid, estimatedCost: q.costUsdPerL === undefined };
  });
  const all = [...rfqs.map((x) => x.day), ...deliveries.map((x) => x.day)].sort(), today = utcDay(now);
  const from = ok(o.from) ? o.from! : all[0] ?? today, to = ok(o.to) ? o.to! : today;
  const keys: string[] = []; for (let d = from, i = 0; d <= to && i < 4000; d = addDay(d, 1), i++) { const k = keyOf(d, g); if (keys.at(-1) !== k) keys.push(k); }
  const B = new Map<string, Bucket>(keys.slice(-400).map((k) => [k, { key: k, rfqs: 0, fulfilled: 0, revenueUsd: 0, litres: 0, feesUsd: 0, feesCollectedUsd: 0, avgFeeUsdPerL: null, avgUpliftL: null }]));
  const inR = (d: string) => d >= from && d <= to;
  for (const r of rfqs) if (inR(r.day)) B.get(keyOf(r.day, g)) && B.get(keyOf(r.day, g))!.rfqs++;
  const del = deliveries.filter((x) => inR(x.day));
  for (const x of del) { const b = B.get(keyOf(x.day, g)); if (!b) continue; b.fulfilled++; b.revenueUsd += x.revenue; b.litres += x.litres; b.feesUsd += x.fee; if (x.paid) b.feesCollectedUsd += x.fee; }
  const buckets = [...B.values()].map((b) => ({ ...b, revenueUsd: r2(b.revenueUsd), feesUsd: r2(b.feesUsd), feesCollectedUsd: r2(b.feesCollectedUsd), avgFeeUsdPerL: b.litres ? +(b.feesUsd / b.litres).toFixed(4) : null, avgUpliftL: b.fulfilled ? Math.round(b.litres / b.fulfilled) : null }));
  const n = rfqs.filter((r) => inR(r.day)).length, L = del.reduce((a, x) => a + x.litres, 0), fees = del.reduce((a, x) => a + x.fee, 0);
  return { from, to, group: g, includeTest: !!o.includeTest, buckets,
    totals: { rfqs: n, fulfilled: del.length, fulfilledPct: n ? Math.round((del.length / n) * 100) : null, revenueUsd: r2(del.reduce((a, x) => a + x.revenue, 0)), revenuePaidUsd: r2(del.filter((x) => x.paid).reduce((a, x) => a + x.revenue, 0)), litres: L,
      avgUpliftL: del.length ? Math.round(L / del.length) : null, feesUsd: r2(fees), feesCollectedUsd: r2(del.filter((x) => x.paid).reduce((a, x) => a + x.fee, 0)), avgFeeUsdPerL: L ? +(fees / L).toFixed(4) : null, estimatedFees: del.filter((x) => x.estimatedCost).length } };
}
