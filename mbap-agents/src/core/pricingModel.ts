import { loadJson, saveJson } from "./persist.js";
import { getSettings } from "./settings.js";

/**
 * The company model's pricing rules (model 14), in code:
 *  - the fee cap falls in a straight line over the 12 quarters of trading, from feeCapUsdPerL to capEndUsdPerL
 *  - the floor in force: fixed overhead net of tender fees / projected litres of the year + AI cost + credit insurance per litre.
 *    Projected litres = litres sold so far + remaining plan x run-rate (sold / plan, at most 100%). Never below the plan floor.
 *  - the launch discount budget: model 14's "EBITDA given back", earned per litre sold in the quarter, capped per quarter.
 *    Unused budget carries within the year; a discount taken before it is earned (year 1 Q1) is charged to the next quarter.
 */
export const PLAN_LITRES_Q = [1.5e6, 3e6, 4.5e6, 6e6, 9e6, 10.5e6, 12e6, 13.5e6, 21e6, 24e6, 26e6, 29e6];
export const BUDGET_CAP_Q = [0, 35271, 72737, 95090, 102523, 125183, 162038, 180464, 305284, 355714, 392152, 438609];
/** per year: fixed overhead net of tender fees, and AI cost + credit insurance per litre (from the model engine) */
export const FIXED_NET = [186500, 100000, 127250], PER_LITRE = [0.0007128, 0.0007679, 0.000841];

const day = (d: Date) => d.toISOString().slice(0, 10);
/** 0..11: the business quarter of a date. Before sales start it is quarter 0. */
export function quarterOf(date: Date | string): number {
  const d = typeof date === "string" ? new Date(date + "T00:00:00Z") : date, s = new Date(getSettings().pricing.salesStart + "T00:00:00Z");
  const months = (d.getUTCFullYear() - s.getUTCFullYear()) * 12 + d.getUTCMonth() - s.getUTCMonth();
  return Math.min(Math.max(Math.floor(months / 3), 0), 11);
}
export const yearOf = (q: number) => Math.floor(q / 4);
export function capFor(date: Date | string): number { const p = getSettings().pricing, q = quarterOf(date); return +(p.feeCapUsdPerL - (q * (p.feeCapUsdPerL - p.capEndUsdPerL)) / 11).toFixed(6); }

interface Sale { quoteId: string; q: number; litres: number; discountUsd: number; at: string }
const st = () => loadJson<{ sales: Sale[] }>("pricing-model", { sales: [] });
/** litres sold in each quarter: invoiced litres entered by the owner, or at least the litres of the sales we confirmed */
export function soldLitres(q: number): number { const rec = st().sales.filter((x) => x.q === q).reduce((a, x) => a + x.litres, 0); return Math.max(getSettings().pricing.actualLitres[q] ?? 0, rec); }

export interface Floor { floorUsdPerL: number; planFloorUsdPerL: number; projectedLitres: number; runRate: number }
export function floorInForce(now = new Date()): Floor {
  const q = quarterOf(now), y = yearOf(q), plan = PLAN_LITRES_Q.slice(4 * y, 4 * y + 4), V = plan.reduce((a, b) => a + b, 0), act = getSettings().pricing.actualLitres.slice(4 * y, 4 * y + 4);
  const reported = act.map((x) => x !== null && x !== undefined), sum = act.reduce((a: number, x) => a + (x ?? 0), 0), planRep = plan.reduce((a, p, i) => a + (reported[i] ? p : 0), 0);
  const runRate = planRep === 0 ? 1 : Math.min(1, sum / planRep), projected = sum + (V - planRep) * runRate;
  const planFloor = FIXED_NET[y] / V + PER_LITRE[y], proj = projected > 0 ? FIXED_NET[y] / projected + PER_LITRE[y] : Infinity;
  return { floorUsdPerL: +Math.max(planFloor, proj).toFixed(6), planFloorUsdPerL: +planFloor.toFixed(6), projectedLitres: projected, runRate };
}

export interface Budget { quarter: number; earnedUsd: number; spentUsd: number; carriedUsd: number; leftUsd: number; capUsd: number }
export function budget(now = new Date()): Budget {
  const q = quarterOf(now), y = yearOf(q), sales = st().sales; let carried = 0;
  for (let i = 4 * y; i < q; i++) carried += Math.min((soldLitres(i) * BUDGET_CAP_Q[i]) / PLAN_LITRES_Q[i], BUDGET_CAP_Q[i]) - sales.filter((x) => x.q === i).reduce((a, x) => a + x.discountUsd, 0);
  const earned = Math.min((soldLitres(q) * BUDGET_CAP_Q[q]) / PLAN_LITRES_Q[q], BUDGET_CAP_Q[q]), spent = sales.filter((x) => x.q === q).reduce((a, x) => a + x.discountUsd, 0);
  return { quarter: q, earnedUsd: +earned.toFixed(2), spentUsd: +spent.toFixed(2), carriedUsd: +carried.toFixed(2), leftUsd: +(earned + carried - spent).toFixed(2), capUsd: BUDGET_CAP_Q[q] };
}
/** The lowest price per litre the budget allows for these litres, given the standard price. */
export const lowestByBudget = (standard: number, litres: number, now = new Date()) => Math.max(0, budget(now).leftUsd) >= 0 && litres > 0 ? standard - Math.max(0, budget(now).leftUsd) / litres : standard;
export const discountOf = (standard: number, price: number, litres: number) => Math.max(0, +((standard - price) * litres).toFixed(2));
/** Charge a sale's discount to the quarter of its uplift date. Idempotent per quote. */
export function recordSale(quoteId: string, litres: number, discountUsd: number, upliftDate: string | undefined, now = new Date()) {
  const s = st(); if (s.sales.some((x) => x.quoteId === quoteId)) return; s.sales.push({ quoteId, q: quarterOf(upliftDate && upliftDate >= day(now) ? upliftDate : now), litres, discountUsd, at: now.toISOString() }); saveJson("pricing-model", s);
}
/** The highest landed cost at which our standard price still undercuts a client's price B, at the full fee and at the floor. */
export function maxBuy(B: number, now = new Date()) { const cap = capFor(now), full = B > (cap / 0.04) * 1.04 ? B - cap : B / 1.04; return { fullFee: +full.toFixed(4), atFloor: +(B - floorInForce(now).floorUsdPerL).toFixed(4) }; }
