import { utcDay } from "./clock.js";
import { lineTotalUsd, sumUsd } from "./money.js";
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

const day = utcDay; // the one clock (clock.ts)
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
interface Sale { quoteId: string; q: number; /** the day the fuel is sold for (uplift day) */ day?: string; litres: number; /** litres metered on the fuel ticket, once known: billing and the budget use it */ metered?: number; discountUsd: number; at: string; revenueUsd?: number; /** proof of payment: a bank statement line or the airport's card receipt */ paid?: { at: string; proof: string } }
const st = () => loadJson<{ sales: Sale[] }>("pricing-model", { sales: [] });
const sold = (x: Sale) => x.metered ?? x.litres;
/** litres sold in a quarter: the owner's override if there is one, else the litres of sales whose payment was proven */
export function soldLitres(q: number): number { const o = getSettings().pricing.actualLitres[q]; return o ?? st().sales.filter((x) => x.q === q && x.paid).reduce((a, x) => a + sold(x), 0); }
/** Record the litres metered on the fuel ticket: they replace the quoted litres for the budget (and for billing). */
export function recordMetered(quoteId: string, litres: number): string { const s = st(), x = s.sales.find((y) => y.quoteId === quoteId); if (!x) return "no sale recorded for that quote"; if (!(litres > 0)) return "REFUSED: metered litres must be positive"; x.metered = Math.round(litres); saveJson("pricing-model", s); return `metered volume ${x.metered.toLocaleString("en-US")} litres recorded (quoted ${x.litres.toLocaleString("en-US")})`; }

// ---------------------------------------------------------------- the daily budget of litres sold
const startOfQuarter = (q: number): Date => { const s = new Date(getSettings().pricing.salesStart + "T00:00:00Z"); return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 3 * q, s.getUTCDate())); };
export const daysInQuarter = (q: number) => Math.round((startOfQuarter(q + 1).getTime() - startOfQuarter(q).getTime()) / 864e5);
/** planned litres for one day: the quarter's plan spread evenly over its calendar days (model 14, Daily budget sheet) */
export function plannedOn(date: string | Date): number { const d = typeof date === "string" ? new Date(date + "T00:00:00Z") : date; if (d < startOfQuarter(0)) return 0; const q = quarterOf(d); return d >= startOfQuarter(12) ? 0 : PLAN_LITRES_Q[q] / daysInQuarter(q); }
const dayIndex = (q: number, through: Date) => Math.min(daysInQuarter(q), Math.max(0, Math.floor((Date.UTC(through.getUTCFullYear(), through.getUTCMonth(), through.getUTCDate()) - startOfQuarter(q).getTime()) / 864e5) + 1));
export interface Progress { year: number; plannedYear: number; plannedToDate: number; actualToDate: number; daysElapsed: number; runRate: number; projected: number; shortfallPct: number; plannedToday: number; actualYesterday: number; plannedYesterday: number }
/** Year to date through yesterday (a day is complete when it is over): planned litres, actual litres (owner override, else payment-proven sales), run-rate and projected year. */
export function progress(now = new Date()): Progress {
  const q0 = quarterOf(now), y = yearOf(q0), through = new Date(now.getTime() - 864e5), ys = day(through), sales = st().sales.filter((x) => x.paid);
  let planned = 0, actual = 0, elapsed = 0, V = 0;
  for (let q = 4 * y; q < 4 * y + 4; q++) {
    V += PLAN_LITRES_Q[q]; const e = dayIndex(q, through); elapsed += e; if (!e) continue; const pl = (PLAN_LITRES_Q[q] * e) / daysInQuarter(q), ov = getSettings().pricing.actualLitres[q];
    planned += pl; actual += ov ?? sales.filter((x) => x.q === q && (x.day ?? "") <= ys).reduce((a, x) => a + sold(x), 0);
  }
  const runRate = planned === 0 ? 1 : Math.min(1, actual / planned), projected = actual + (V - planned) * runRate, onDay = (d: string) => sales.filter((x) => x.day === d).reduce((a, x) => a + sold(x), 0);
  return { year: y + 1, plannedYear: V, plannedToDate: planned, actualToDate: actual, daysElapsed: elapsed, runRate, projected, shortfallPct: planned > 0 ? Math.max(0, +(((planned - actual) / planned) * 100).toFixed(2)) : 0, plannedToday: plannedOn(now), plannedYesterday: plannedOn(through), actualYesterday: onDay(ys) };
}
/** a lift is only priced once a week of the year has passed: a day of noise must not move prices */
export const MIN_DAYS_FOR_LIFT = 7;

export interface Floor { floorUsdPerL: number; planFloorUsdPerL: number; projectedLitres: number; runRate: number }
export function floorInForce(now = new Date()): Floor {
  const y = yearOf(quarterOf(now)), V = PLAN_LITRES_Q.slice(4 * y, 4 * y + 4).reduce((a, b) => a + b, 0), pg = progress(now), planFloor = FIXED_NET[y] / V + PER_LITRE[y];
  const live = pg.daysElapsed >= MIN_DAYS_FOR_LIFT, runRate = live ? Math.max(0.05, pg.runRate) : 1, projected = live ? pg.actualToDate + (V - pg.plannedToDate) * runRate : V, proj = FIXED_NET[y] / projected + PER_LITRE[y];
  return { floorUsdPerL: +Math.max(planFloor, proj).toFixed(6), planFloorUsdPerL: +planFloor.toFixed(6), projectedLitres: projected, runRate };
}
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

const asDate = (d: Date | string) => (typeof d === "string" ? new Date(d + "T00:00:00Z") : d);
/** fee lift for the year of a date, as known at asOf: 0 at plan, else the floor in force minus the planned average fee. A date in another year than asOf has none yet. */
export function feeLift(date: Date | string = new Date(), asOf: Date = typeof date === "string" ? new Date() : date): number { const y = yearOf(quarterOf(date)); if (y !== yearOf(quarterOf(asOf))) return 0; return +Math.max(0, floorInForce(asOf).floorUsdPerL - plannedAvgFee(y)).toFixed(6); }
/** the fee charged: fee + lift, never above the cap from the cap quarter on (Y1 Q2); year 1 Q1 is exempt */
export function standardMarkup(date: Date | string = new Date(), asOf?: Date): number { const p = getSettings().pricing; if (typeof p.fixedFeeUsdPerL === "number" && p.fixedFeeUsdPerL > 0) return +p.fixedFeeUsdPerL.toFixed(6); /* the owner chose one fee for every quote */ const raw = feeFor(date) + feeLift(date, asOf); return +(quarterOf(date) + 1 >= p.feeCapFromQuarter ? Math.min(p.feeCapUsdPerL, raw) : raw).toFixed(6); }
/** how much of the lift the cap swallowed (0 when none) */
export const liftLost = (date: Date | string = new Date(), asOf?: Date) => +Math.max(0, feeFor(date) + feeLift(date, asOf) - standardMarkup(date, asOf)).toFixed(6);
/** the floor mark-up: the lower of the floor in force and the fee charged */
export const floorMarkup = (date: Date | string = new Date(), asOf?: Date) => +Math.min(floorInForce(asOf ?? (typeof date === "string" ? new Date() : date)).floorUsdPerL, standardMarkup(date, asOf)).toFixed(6);
export const discountOf = (standard: number, price: number, litres: number) => { const L = Math.round(litres); return Math.max(0, sumUsd([lineTotalUsd(standard, L), -lineTotalUsd(price, L)])); };
/** Record a confirmed sale and the EBITDA given up on it (price below standard). Idempotent per quote. */
export function recordSale(quoteId: string, litres: number, discountUsd: number, upliftDate: string | undefined, now = new Date()) {
  const s = st(); if (s.sales.some((x) => x.quoteId === quoteId)) return; const dd = upliftDate && /^\d{4}-\d{2}-\d{2}$/.test(upliftDate) && upliftDate >= day(now) ? upliftDate : day(now); s.sales.push({ quoteId, q: quarterOf(dd), day: dd, litres, discountUsd, at: now.toISOString() }); saveJson("pricing-model", s);
}
/** The highest all-in supplier price at which our standard price still matches a client's price B (C_max = B - fee), and at the floor. */
export function maxBuy(B: number, now = new Date(), date: Date | string = now) { return { fullFee: +(B - standardMarkup(date, now)).toFixed(4), atFloor: +(B - floorMarkup(date, now)).toFixed(4) }; }

/** Cumulative planned and actual litres for every day of the current sales year through yesterday (for the graphs). An owner override for a quarter is spread evenly over that quarter's elapsed days. */
export function dailySeries(now = new Date()): { date: string; planned: number; actual: number; plannedCum: number; actualCum: number }[] {
  const q0 = quarterOf(now), y = yearOf(q0), through = new Date(now.getTime() - 864e5), sales = st().sales.filter((x) => x.paid), ov = getSettings().pricing.actualLitres, out: { date: string; planned: number; actual: number; plannedCum: number; actualCum: number }[] = []; let pc = 0, ac = 0;
  for (let q = 4 * y; q < 4 * y + 4; q++) {
    const e = dayIndex(q, through); for (let k = 0; k < e; k++) {
      const date = day(new Date(startOfQuarter(q).getTime() + k * 864e5)), planned = PLAN_LITRES_Q[q] / daysInQuarter(q), actual = ov[q] != null ? ov[q]! / e : sales.filter((x) => x.day === date).reduce((a, x) => a + sold(x), 0);
      pc += planned; ac += actual; out.push({ date, planned, actual, plannedCum: pc, actualCum: ac });
    }
  }
  return out;
}
