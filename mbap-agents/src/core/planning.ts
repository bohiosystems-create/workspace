import { randomBytes } from "node:crypto";
import { loadJson, saveJson } from "./persist.js";
import { COGS_CATS, OPEX_CATS, addMonths, allExpenses, baseFromActuals, monthExpenses, pnl, parsePeriod } from "./ledger.js";
import { costForMonth } from "./itcosts.js";
import { PRICING } from "../knowledge/pricing.js";

/**
 * Planning and forecasting: opex forecast, capex plan and depreciation, integrated P&L + cash plan with scenarios, budgets and budget-vs-actual.
 * Everything is computed here, in code, in USD. The CFO agent explains and recommends; it never does this arithmetic itself.
 */
export const TECH = "agents_and_infrastructure (measured)";
const r2 = (n: number) => +n.toFixed(2) || 0, r4 = (n: number) => +n.toFixed(4) || 0;
const ym = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
export const monthsFrom = (from: string, n: number) => Array.from({ length: n }, (_, i) => addMonths(from, i));
export const nextMonth = (now = new Date()) => addMonths(ym(now), 1);

// ---------------- CAPEX ----------------
export const CAPEX_CATS = ["it_equipment", "vehicles", "ground_equipment", "fuel_infrastructure", "software_development", "office_fitout", "other"] as const;
export const LIFE: Record<(typeof CAPEX_CATS)[number], number> = { it_equipment: 36, vehicles: 60, ground_equipment: 84, fuel_infrastructure: 120, software_development: 36, office_fitout: 60, other: 60 };
export const CAPEX_THRESHOLD = () => Number(process.env.CAPEX_THRESHOLD_USD ?? 2000);
export const CAPEX_APPROVAL = () => Number(process.env.CAPEX_APPROVAL_USD ?? 10000);
export interface Capex { id: string; name: string; category: (typeof CAPEX_CATS)[number]; amountUsd: number; date: string; usefulLifeMonths: number; salvageUsd: number; status: "planned" | "committed" | "spent" | "cancelled"; vendor?: string; notes?: string }
const capexAll = () => loadJson<Capex[]>("capex", []);
export const listCapex = (includeCancelled = false) => capexAll().filter((c) => includeCancelled || c.status !== "cancelled").sort((a, b) => a.date.localeCompare(b.date));
export function addCapex(c: Omit<Capex, "id" | "usefulLifeMonths" | "salvageUsd" | "status"> & Partial<Pick<Capex, "usefulLifeMonths" | "salvageUsd" | "status">>, force = false): { ok: true; item: Capex; needsApproval: boolean } | { ok: false; error: string } {
  if (c.amountUsd < CAPEX_THRESHOLD() && !force) return { ok: false, error: `$${c.amountUsd} is below the capitalisation threshold of $${CAPEX_THRESHOLD()}: record it as an operating expense instead (or set force if the owner decided to capitalise it)` };
  const life = c.usefulLifeMonths ?? LIFE[c.category], salvage = c.salvageUsd ?? 0;
  if (salvage >= c.amountUsd) return { ok: false, error: "salvage value must be below the cost" };
  const item: Capex = { id: "CX-" + randomBytes(3).toString("hex"), status: "planned", ...c, usefulLifeMonths: life, salvageUsd: salvage };
  const all = capexAll(); all.push(item); saveJson("capex", all); return { ok: true, item, needsApproval: c.amountUsd >= CAPEX_APPROVAL() };
}
export function updateCapex(id: string, patch: Partial<Pick<Capex, "status" | "date" | "amountUsd" | "usefulLifeMonths" | "notes">>): boolean { const all = capexAll(), c = all.find((x) => x.id === id); if (!c) return false; Object.assign(c, patch); saveJson("capex", all); return true; }
export function removeCapex(id: string): boolean { const all = capexAll(), n = all.filter((x) => x.id !== id); saveJson("capex", n); return n.length !== all.length; }

/** Straight-line depreciation: starts the month AFTER purchase, runs for the useful life, never below salvage. */
export function depreciationFor(c: Capex, month: string): number {
  const start = addMonths(c.date.slice(0, 7), 1), end = addMonths(start, c.usefulLifeMonths - 1);
  return month >= start && month <= end ? (c.amountUsd - c.salvageUsd) / c.usefulLifeMonths : 0;
}
export function netBookValue(c: Capex, month: string): number {
  if (month < c.date.slice(0, 7)) return 0;
  let acc = 0; for (let m = addMonths(c.date.slice(0, 7), 1); m <= month; m = addMonths(m, 1)) acc += depreciationFor(c, m);
  return Math.max(c.salvageUsd, c.amountUsd - acc);
}
export function capexSchedule(from: string, months: number, opts: { delayMonths?: number; scalePct?: number } = {}) {
  const items = listCapex(), ms = monthsFrom(from, months), delay = opts.delayMonths ?? 0, scale = (100 + (opts.scalePct ?? 0)) / 100;
  const rows = ms.map((m) => {
    const spend = items.filter((c) => addMonths(c.date.slice(0, 7), delay) === m).reduce((t, c) => t + c.amountUsd * scale, 0);
    const dep = items.reduce((t, c) => t + depreciationFor({ ...c, date: addMonths(c.date.slice(0, 7), delay) + "-01" }, m) * scale, 0);
    const nbv = items.reduce((t, c) => t + netBookValue({ ...c, date: addMonths(c.date.slice(0, 7), delay) + "-01" }, m) * scale, 0);
    return { month: m, capexCash: r2(spend), depreciation: r2(dep), netBookValue: r2(nbv) };
  });
  return { items: items.map((c) => ({ ...c, depreciationPerMonth: r2((c.amountUsd - c.salvageUsd) / c.usefulLifeMonths), needsApproval: c.amountUsd >= CAPEX_APPROVAL() })), months: rows, totalCapex: r2(rows.reduce((t, r) => t + r.capexCash, 0)), totalDepreciation: r2(rows.reduce((t, r) => t + r.depreciation, 0)) };
}

// ---------------- OPEX FORECAST ----------------
export interface Add { category: string; startMonth: string; endMonth?: string; monthlyUsd?: number; oneOffUsd?: number; note?: string }
export interface OpexOpts { from?: string; months?: number; inflationPctAnnual?: number; adds?: Add[]; agentCostGrowthPctPerMonth?: number }
const sd = (xs: number[]) => { if (xs.length < 3) return null; const m = xs.reduce((a, b) => a + b, 0) / xs.length; return Math.sqrt(xs.reduce((t, x) => t + (x - m) ** 2, 0) / (xs.length - 1)); };

export function opexForecast(o: OpexOpts = {}, now = new Date()) {
  const from = o.from ?? nextMonth(now), n = o.months ?? 12, ms = monthsFrom(from, n), infl = (o.inflationPctAnnual ?? 0) / 100;
  const entries = allExpenses().filter((e) => !(COGS_CATS as readonly string[]).includes(e.category));
  // History window: up to 6 COMPLETE months before the current one, never earlier than the first ledger entry.
  const firstEntry = entries.map((e) => e.date.slice(0, 7)).sort()[0], histMonths: string[] = [];
  for (let k = 1; k <= 6 && firstEntry; k++) { const m = addMonths(ym(now), -k); if (m < firstEntry) break; histMonths.push(m); }
  const cats = [...OPEX_CATS] as string[]; const out: { category: string; monthly: { month: string; committed: number; runRate: number; planned: number; total: number }[]; total: number; basis: string }[] = []; let varSum = 0;
  for (const c of cats) {
    const monthlyNon = histMonths.map((m) => monthExpenses(m).filter((e) => e.category === c && !e.recurring).reduce((t, e) => t + e.monthUsd, 0));
    const runRate = monthlyNon.length ? monthlyNon.reduce((a, b) => a + b, 0) / monthlyNon.length : 0, s = sd(monthlyNon);
    const rows = ms.map((m, i) => {
      const committed = monthExpenses(m).filter((e) => e.category === c && e.recurring).reduce((t, e) => t + e.monthUsd, 0);
      const planned = (o.adds ?? []).filter((a) => a.category === c).reduce((t, a) => t + ((m >= a.startMonth && (!a.endMonth || m <= a.endMonth) ? (a.monthlyUsd ?? 0) : 0) + (a.oneOffUsd && a.startMonth === m ? a.oneOffUsd : 0)), 0);
      const rr = runRate * (1 + infl) ** (i / 12);
      if (s !== null) varSum += (s * (1 + infl) ** (i / 12)) ** 2;
      return { month: m, committed: r2(committed), runRate: r2(rr), planned: r2(planned), total: r2(committed + rr + planned) };
    });
    out.push({ category: c, monthly: rows, total: r2(rows.reduce((t, r) => t + r.total, 0)), basis: monthlyNon.length ? `run-rate of non-recurring spend over ${monthlyNon.length} month(s): $${r2(runRate)}/month` : "no history: only committed recurring items and planned additions" });
  }
  // agents and infrastructure: measured cost, trailing 3 complete months, optional growth
  const last3 = [1, 2, 3].map((k) => costForMonth(addMonths(ym(now), -k)).totalUsd), techBase = last3.reduce((a, b) => a + b, 0) / 3, g = (o.agentCostGrowthPctPerMonth ?? 0) / 100;
  const techAdds = (o.adds ?? []).filter((a) => a.category === TECH);
  const techRows = ms.map((m, i) => { const planned = techAdds.reduce((t, a) => t + ((m >= a.startMonth && (!a.endMonth || m <= a.endMonth) ? (a.monthlyUsd ?? 0) : 0) + (a.oneOffUsd && a.startMonth === m ? a.oneOffUsd : 0)), 0), base = techBase * (1 + g) ** (i + 1); return { month: m, committed: 0, runRate: r2(base), planned: r2(planned), total: r2(base + planned) }; });
  out.push({ category: TECH, monthly: techRows, total: r2(techRows.reduce((t, r) => t + r.total, 0)), basis: `measured agent and infrastructure cost, trailing 3-month average $${r2(techBase)}/month${g ? `, growing ${o.agentCostGrowthPctPerMonth}% a month` : ""}` });
  const byMonth = ms.map((m, i) => ({ month: m, total: r2(out.reduce((t, c) => t + c.monthly[i].total, 0)), committed: r2(out.reduce((t, c) => t + c.monthly[i].committed, 0)), runRate: r2(out.reduce((t, c) => t + c.monthly[i].runRate, 0)), planned: r2(out.reduce((t, c) => t + c.monthly[i].planned, 0)) }));
  const total = r2(byMonth.reduce((t, r) => t + r.total, 0)), sigma = Math.sqrt(varSum);
  const trailing = (() => { const p = parsePeriod("last-12-months", now); return pnl(p, now).opex.total; })();
  const unknown = (o.adds ?? []).filter((a) => ![...OPEX_CATS, TECH].includes(a.category as never)).map((a) => a.category);
  return { from, months: n, categories: out.filter((c) => c.total !== 0 || c.category === TECH), byMonth, total, committedTotal: r2(byMonth.reduce((t, r) => t + r.committed, 0)), plannedTotal: r2(byMonth.reduce((t, r) => t + r.planned, 0)), trailing12Actual: r2(trailing),
    uncertainty: sigma > 0 ? { oneSigma: r2(sigma), lowTotal: r2(total - sigma), highTotal: r2(total + sigma), basis: "spread of monthly non-recurring spend (about 68% of outcomes), assuming categories move independently" } : { oneSigma: null, note: "not enough history (3+ months) to estimate a range" },
    notes: [...(histMonths.length === 0 ? ["No expense history: the forecast contains only committed recurring items and planned additions."] : []), ...(unknown.length ? [`Ignored planned items with unknown categories: ${unknown.join(", ")}`] : []), "Committed = recurring contracts in the ledger; run-rate = average non-recurring spend; planned = additions you specified. Inflation applies to run-rate only."] };
}

// ---------------- INTEGRATED PLAN (P&L + cash) ----------------
export interface Scenario { name: string; litresPerMonth?: number; litresGrowthPctPerMonth?: number; sellPerLitre?: number; buyPerLitre?: number; creditDays?: number; payableDays?: number; opexInflationPctAnnual?: number; opexAdds?: Add[]; capexDelayMonths?: number; capexScalePct?: number; agentCostGrowthPctPerMonth?: number }
export interface PlanOpts { from?: string; months?: number; openingCash?: number; baselinePeriod?: string; costOfCapitalPct?: number; taxRatePct?: number; scenarios?: Scenario[] }
export function planForecast(o: PlanOpts = {}, now = new Date()) {
  const from = o.from ?? nextMonth(now), n = Math.min(36, Math.max(1, o.months ?? 12)), ms = monthsFrom(from, n), coc = (o.costOfCapitalPct ?? 8) / 100, tax = (o.taxRatePct ?? 0) / 100;
  const { base, source } = baseFromActuals(o.baselinePeriod ?? "last-quarter", {}, now);
  const scenarios = o.scenarios?.length ? o.scenarios : [{ name: "Base" }], notes: string[] = [`Baseline: ${source}.`];
  if (!base.litresPerMonth) notes.push("No sales history in the baseline period: give litresPerMonth, otherwise revenue is zero.");
  if (o.openingCash === undefined) notes.push("Opening cash was not given: cash rows show the cumulative CHANGE in cash, not a balance.");
  const results = scenarios.map((sc) => {
    const litres0 = sc.litresPerMonth ?? base.litresPerMonth, sell = sc.sellPerLitre ?? base.sellPerLitre, buy = sc.buyPerLitre ?? (base.buyPerLitre || PRICING.buyCost), g = (sc.litresGrowthPctPerMonth ?? 0) / 100, cd = sc.creditDays ?? base.creditDays, pd = sc.payableDays ?? 0;
    const ox = opexForecast({ from, months: n, inflationPctAnnual: sc.opexInflationPctAnnual, adds: sc.opexAdds, agentCostGrowthPctPerMonth: sc.agentCostGrowthPctPerMonth }, now), cx = capexSchedule(from, n, { delayMonths: sc.capexDelayMonths, scalePct: sc.capexScalePct });
    // Opening balances are TODAY's position (baseline volume, price and terms), so a scenario that changes terms or volume shows its one-time working-capital effect.
    let recvPrev = base.litresPerMonth * base.sellPerLitre * base.creditDays / 30, payPrev = base.litresPerMonth * (base.buyPerLitre || PRICING.buyCost) * 0 / 30, cash = o.openingCash ?? 0, cum = 0, min = Infinity, minMonth = "", neg = 0;
    const rows = ms.map((m, i) => {
      const litres = litres0 * (1 + g) ** (i + 1), revenue = litres * sell, cogs = litres * buy, gross = revenue - cogs, opex = ox.byMonth[i].total, ebitda = gross - opex, dep = cx.months[i].depreciation, ebit = ebitda - dep;
      const recv = revenue * cd / 30, pay = cogs * pd / 30, dWc = (recv - recvPrev) - (pay - payPrev), fin = recv * coc / 12, taxes = Math.max(0, ebit - fin) * tax, capex = cx.months[i].capexCash;
      const fcf = ebitda - fin - taxes - capex - dWc; recvPrev = recv; payPrev = pay; cash += fcf; cum += fcf; if (cash < min) { min = cash; minMonth = m; } if (cash < 0 && o.openingCash !== undefined) neg++;
      return { month: m, litres: Math.round(litres), revenue: r2(revenue), cogs: r2(cogs), grossProfit: r2(gross), opex: r2(opex), ebitda: r2(ebitda), depreciation: r2(dep), ebit: r2(ebit), financingCost: r2(fin), tax: r2(taxes), capex: r2(capex), workingCapitalChange: r2(dWc), freeCashFlow: r2(fcf), cash: r2(o.openingCash !== undefined ? cash : cum) };
    });
    const S = (k: keyof (typeof rows)[0]) => r2(rows.reduce((t, r) => t + (r[k] as number), 0));
    return { name: sc.name, assumptions: { litresPerMonth: Math.round(litres0), litresGrowthPctPerMonth: sc.litresGrowthPctPerMonth ?? 0, sellPerLitre: r4(sell), buyPerLitre: r4(buy), creditDays: cd, payableDays: pd, opexInflationPctAnnual: sc.opexInflationPctAnnual ?? 0, capexDelayMonths: sc.capexDelayMonths ?? 0, capexScalePct: sc.capexScalePct ?? 0, extraOpexItems: sc.opexAdds?.length ?? 0 },
      totals: { litres: S("litres"), revenue: S("revenue"), grossProfit: S("grossProfit"), opex: S("opex"), ebitda: S("ebitda"), depreciation: S("depreciation"), ebit: S("ebit"), financingCost: S("financingCost"), tax: S("tax"), capex: S("capex"), workingCapitalChange: S("workingCapitalChange"), freeCashFlow: S("freeCashFlow") },
      cash: { closing: rows.at(-1)!.cash, lowest: r2(o.openingCash !== undefined ? min : Math.min(...rows.map((r) => r.cash))), lowestMonth: o.openingCash !== undefined ? minMonth : rows.reduce((a, r) => (r.cash < a.cash ? r : a), rows[0]).month, monthsBelowZero: neg, opening: o.openingCash ?? null }, months: rows };
  });
  const cmp = results.map((r) => ({ scenario: r.name, ebitda: r.totals.ebitda, ebitdaVsFirst: r2(r.totals.ebitda - results[0].totals.ebitda), workingCapital: r2(-r.totals.workingCapitalChange), freeCashFlow: r.totals.freeCashFlow, lowestCash: r.cash.lowest, lowestCashMonth: r.cash.lowestMonth, closingCash: r.cash.closing }));
  return { from, months: n, notes: [...notes, "Read EBITDA and cash together: a fall in volume releases working capital (receivables shrink), which can make cash look better than profit; growth and slower-paying customers absorb cash even when profit rises. In the comparison, workingCapital > 0 is cash released, < 0 is cash absorbed.", "Working capital: receivables = revenue x credit days / 30; payables = COGS x payable days / 30. Financing cost = receivables x cost of capital / 12 (below EBITDA). Tax applies to positive EBIT after financing, at the rate given (default 0)."], scenarios: results, comparison: cmp };
}

// ---------------- BUDGETS ----------------
export interface Budget { id: string; name: string; year: number; created: string; source: "forecast" | "manual"; lines: Record<string, number[]>; capex: { id: string; name: string; amountUsd: number; date: string }[]; assumptions: string }
const budgets = () => loadJson<Budget[]>("budgets", []);
export const listBudgets = () => budgets().map((b) => ({ id: b.id, name: b.name, year: b.year, created: b.created, source: b.source, opexTotal: r2(Object.values(b.lines).flat().reduce((a, c) => a + c, 0)), capexTotal: r2(b.capex.reduce((t, c) => t + c.amountUsd, 0)), assumptions: b.assumptions }));
export function saveBudget(name: string, year: number, o: OpexOpts & { assumptions?: string } = {}, now = new Date()): Budget {
  const f = opexForecast({ ...o, from: `${year}-01`, months: 12 }, now), lines: Record<string, number[]> = {};
  for (const c of f.categories) lines[c.category] = c.monthly.map((m) => m.total);
  const b: Budget = { id: "BG-" + randomBytes(3).toString("hex"), name, year, created: new Date().toISOString(), source: "forecast", lines, capex: listCapex().filter((c) => c.date.startsWith(String(year))).map((c) => ({ id: c.id, name: c.name, amountUsd: c.amountUsd, date: c.date })), assumptions: o.assumptions ?? `Opex forecast built ${new Date().toISOString().slice(0, 10)} (inflation ${o.inflationPctAnnual ?? 0}%, ${o.adds?.length ?? 0} planned additions)` };
  const all = budgets(); all.push(b); saveJson("budgets", all); return b;
}
export function budgetVsActual(period: string, budgetId?: string, now = new Date()) {
  const all = budgets(), p = parsePeriod(period, now), year = Number(p.months[0].slice(0, 4)), b = budgetId ? all.find((x) => x.id === budgetId) : all.filter((x) => x.year === year).sort((a, c) => c.created.localeCompare(a.created))[0];
  if (!b) return { error: `no budget for ${year}: save one first (save_budget)` };
  const idx = (m: string) => Number(m.slice(5, 7)) - 1, inYear = p.months.filter((m) => m.startsWith(String(b.year)));
  const actualBy = new Map<string, number>(); for (const m of inYear) { const x = pnl(m, now); for (const l of x.opex.lines) actualBy.set(l.category, (actualBy.get(l.category) ?? 0) + l.usd); }
  const cats = new Set([...Object.keys(b.lines), ...actualBy.keys()]), flags: string[] = [];
  const lines = [...cats].map((c) => { const bud = r2(inYear.reduce((t, m) => t + (b.lines[c]?.[idx(m)] ?? 0), 0)), act = r2(actualBy.get(c) ?? 0), v = r2(act - bud), pct = bud ? +(100 * v / bud).toFixed(1) : null; if (v > 500 && (pct === null || pct > 10)) flags.push(`${c} is $${v} over budget${pct !== null ? ` (${pct}%)` : " (no budget set)"}`); return { category: c, budget: bud, actual: act, variance: v, variancePct: pct }; }).sort((a, c) => c.variance - a.variance);
  const totB = r2(lines.reduce((t, l) => t + l.budget, 0)), totA = r2(lines.reduce((t, l) => t + l.actual, 0));
  // full-year outlook: actual so far + remaining budget, and actual so far + run-rate
  const done = inYear.length, ytdMonths = Array.from({ length: 12 }, (_, i) => `${b.year}-${String(i + 1).padStart(2, "0")}`), remaining = ytdMonths.filter((m) => m > inYear.at(-1)!);
  const remBudget = r2(Object.values(b.lines).reduce((t, arr) => t + remaining.reduce((s, m) => s + (arr[idx(m)] ?? 0), 0), 0)), fullBudget = r2(Object.values(b.lines).flat().reduce((a, c) => a + c, 0));
  const capexAct = listCapex().filter((c) => c.status === "spent" && c.date.startsWith(String(b.year)) && c.date.slice(0, 7) <= inYear.at(-1)!).reduce((t, c) => t + c.amountUsd, 0), capexBud = b.capex.filter((c) => c.date.slice(0, 7) <= inYear.at(-1)!).reduce((t, c) => t + c.amountUsd, 0);
  return { budget: { id: b.id, name: b.name, year: b.year }, period: p.label, monthsCovered: done, opex: { budget: totB, actual: totA, variance: r2(totA - totB), variancePct: totB ? +(100 * (totA - totB) / totB).toFixed(1) : null, lines }, flags,
    outlook: { fullYearBudget: fullBudget, actualPlusRemainingBudget: r2(totA + remBudget), actualPlusRunRate: done ? r2(totA + (totA / done) * remaining.length) : null, note: "Two views of the year end: keep the rest of the budget as planned, or continue at the actual monthly run-rate." },
    capex: { budgetToDate: r2(capexBud), spentToDate: r2(capexAct), variance: r2(capexAct - capexBud) } };
}
