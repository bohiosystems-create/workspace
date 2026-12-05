import { loadJson, saveJson } from "./persist.js";
import { getSettings } from "./settings.js";

/**
 * The company model's pricing rules (model 14, pricing method 3), in code:
 *  - the price is the supplier's all-in cost + a fixed fee per litre for the business quarter of the uplift date (+ a fee lift if the year runs behind plan)
 *  - the floor in force: fixed overhead / projected litres of the year + AI cost + credit insurance per litre. Projected litres = litres sold so far
 *    + remaining plan x run-rate (sold / plan, at most 100%). Never below the plan floor. It is tested on the year's AVERAGE fee, not on each quarter.
 *  - the fee lift: floor in force minus the year's planned average fee (0 if the average already covers it), added to every quarter's fee for the rest of the year
 *  - a quote below the standard fee needs the owner and comes straight off EBITDA (logged, with the total reported)
 */
export const PLAN_LITRES_Q = [1.5e6, 3e6, 4.5e6, 6e6, 9e6, 10.5e6, 12e6, 13.5e6, 21e6, 24e6, 26e6, 29e6];
/** per year: fixed overhead (no tender fees in the plan), and AI cost + credit insurance per litre (from the model engine) */
export const FIXED_NET = [186500, 250000, 427250], PER_LITRE = [0.0007128, 0.0008171, 0.000841];

const day = (d: Date) => d.toISOString().slice(0, 10);
/** 0..11: the business quarter of a date. Before sales start it is quarter 0. */
export function quarterOf(date: Date | string): number {
  const d = typeof date === "string" ? new Date(date + "T00:00:00Z") : date, s = new Date(getSettings().pricing.salesStart + "T00:00:00Z");
  const months = (d.getUTCFullYear() - s.getUTCFullYear()) * 12 + d.getUTCMonth() - s.getUTCMonth();
  return Math.min(Math.max(Math.floor(months / 3), 0), 11);
}
export const yearOf = (q: number) => Math.floor(q / 4);
export const feeFor = (date: Date | string) => getSettings().pricing.feeUsdPerL[quarterOf(date)];
/** the year's planned average fee: fees weighted by planned litres (year 1 = 205,575 / 15M = 0.013705) */
export function plannedAvgFee(y: number): number { const f = getSettings().pricing.feeUsdPerL; let a = 0, v = 0; for (let i = 4 * y; i < 4 * y + 4; i++) { a += f[i] * PLAN_LITRES_Q[i]; v += PLAN_LITRES_Q[i]; } return a / v; }
interface Sale { quoteId: string; q: number; litres: number; discountUsd: number; at: string; revenueUsd?: number; /** proof of payment: a bank statement line or the airport's card receipt */ paid?: { at: string; proof: string } }
const st = () => loadJson<{ sales: Sale[] }>("pricing-model", { sales: [] });
/** litres sold in a quarter: the owner's override if there is one, else the litres of sales whose payment was proven */
export function soldLitres(q: number): number { const o = getSettings().pricing.actualLitres[q]; return o ?? st().sales.filter((x) => x.q === q && x.paid).reduce((a, x) => a + x.litres, 0); }
/** Payment proof (bank statement or card receipt): only then does a sale count as revenue and litres sold. Never on a client's word. */
export function recordPaymentProof(quoteId: string, proof: string, revenueUsd: number, now = new Date()): string {
  const s = st(), x = s.sales.find((y) => y.quoteId === quoteId); if (!x) return "REFUSED: no confirmed sale for that quote";
  if (proof.trim().length < 5) return "REFUSED: say what the proof is (bank statement line, airport card receipt) and where it came from"; if (!(revenueUsd > 0)) return "REFUSED: the amount received must be positive";
  x.paid = { at: now.toISOString(), proof: proof.trim().slice(0, 200) }; x.revenueUsd = +revenueUsd.toFixed(2); saveJson("pricing-model", s); return `Payment logged for ${quoteId}: USD ${x.revenueUsd.toLocaleString("en-US")}, ${x.litres.toLocaleString("en-US")} litres counted as sold.`;
}
/** Year to date (calendar year of now): revenue and litres from proven payments, plus what is still unpaid. */
export function salesYtd(now = new Date()) {
  const y = String(now.getUTCFullYear()), all = st().sales.filter((x) => x.at.startsWith(y)), paid = all.filter((x) => x.paid), q = quarterOf(now), avg = paid.length ? paid.reduce((a, x) => a + (x.revenueUsd ?? 0), 0) : 0;
  const L = paid.reduce((a, x) => a + x.litres, 0), o = getSettings().pricing.actualLitres;
  return { year: y, revenueUsd: +avg.toFixed(2), litresSold: L, salesConfirmed: all.length, unpaidSales: all.length - paid.length, unpaidLitres: all.filter((x) => !x.paid).reduce((a, x) => a + x.litres, 0), ownerOverrides: o.map((v, i) => (v === null ? null : { quarter: i + 1, litres: v })).filter(Boolean), quarter: q + 1, feeLiftUsdPerL: feeLift(now), floorInForce: floorInForce(now), ebitdaGivenUpYtd: +all.reduce((a, x) => a + x.discountUsd, 0).toFixed(2), ebitdaGivenUpThisMonth: +all.filter((x) => x.at.slice(0, 7) === now.toISOString().slice(0, 7)).reduce((a, x) => a + x.discountUsd, 0).toFixed(2) };
}
export interface Floor { floorUsdPerL: number; planFloorUsdPerL: number; projectedLitres: number; runRate: number }
export function floorInForce(now = new Date()): Floor {
  const q = quarterOf(now), y = yearOf(q), plan = PLAN_LITRES_Q.slice(4 * y, 4 * y + 4), V = plan.reduce((a, b) => a + b, 0), act = getSettings().pricing.actualLitres.slice(4 * y, 4 * y + 4);
  const lit = plan.map((_, i) => { const qi = 4 * y + i; return act[i] !== null && act[i] !== undefined ? act[i]! : qi < q && soldLitres(qi) > 0 ? soldLitres(qi) : null; }), reported = lit.map((x) => x !== null), sum = lit.reduce((a: number, x) => a + (x ?? 0), 0), planRep = plan.reduce((a, p, i) => a + (reported[i] ? p : 0), 0);
  const runRate = planRep === 0 ? 1 : Math.min(1, sum / planRep), projected = sum + (V - planRep) * runRate;
  const planFloor = FIXED_NET[y] / V + PER_LITRE[y], proj = projected > 0 ? FIXED_NET[y] / projected + PER_LITRE[y] : Infinity;
  return { floorUsdPerL: +Math.max(planFloor, proj).toFixed(6), planFloorUsdPerL: +planFloor.toFixed(6), projectedLitres: projected, runRate };
}

/** fee lift for the year of a date: 0 at plan, else the floor in force minus the planned average fee */
export function feeLift(date: Date | string = new Date()): number { const y = yearOf(quarterOf(date)); return +Math.max(0, floorInForce(typeof date === "string" ? new Date(date + "T00:00:00Z") : date).floorUsdPerL - plannedAvgFee(y)).toFixed(6); }
/** the standard mark-up over the supplier's all-in cost for a date, and the floor mark-up (the lower of the floor in force and the standard fee) */
export const standardMarkup = (date: Date | string = new Date()) => +(feeFor(date) + feeLift(date)).toFixed(6);
export const floorMarkup = (date: Date | string = new Date()) => +Math.min(floorInForce(typeof date === "string" ? new Date(date + "T00:00:00Z") : date).floorUsdPerL, standardMarkup(date)).toFixed(6);
export const discountOf = (standard: number, price: number, litres: number) => Math.max(0, +((standard - price) * litres).toFixed(2));
/** Record a confirmed sale and the EBITDA given up on it (price below standard). Idempotent per quote. */
export function recordSale(quoteId: string, litres: number, discountUsd: number, upliftDate: string | undefined, now = new Date()) {
  const s = st(); if (s.sales.some((x) => x.quoteId === quoteId)) return; s.sales.push({ quoteId, q: quarterOf(upliftDate && upliftDate >= day(now) ? upliftDate : now), litres, discountUsd, at: now.toISOString() }); saveJson("pricing-model", s);
}
/** The highest all-in supplier price at which our standard price still matches a client's price B (C_max = B - fee), and at the floor. */
export function maxBuy(B: number, now = new Date()) { return { fullFee: +(B - standardMarkup(now)).toFixed(4), atFloor: +(B - floorMarkup(now)).toFixed(4) }; }
