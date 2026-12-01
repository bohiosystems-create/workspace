// CFO planning: opex forecast, capex and depreciation, integrated plan with scenarios, budgets and variance. Numbers are checked by hand.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-plan-"));
const P = await import("../src/core/planning.js");
const L = await import("../src/core/ledger.js");
const T = await import("../src/tools/planning.js");
const { invoices } = await import("../src/data/store.js");
const { runCtx } = await import("../src/core/context.js");
const { agents } = await import("../src/agents/index.js");
const { runReport } = await import("../src/core/reports.js");
const { getSettings } = await import("../src/core/settings.js");

const NOW = new Date("2026-12-15T10:00:00Z"), near = (a: number | null | undefined, b: number, t = 0.01) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) <= t, `${a} vs ${b}`);
invoices.clear();
const inv = (id: string, issued: string, litres: number, price: number) => invoices.set(id, { id, customer: "C", billingEmail: "a@b.co", litres, pricePerLitre: price, amount: +(litres * price).toFixed(2), currency: "USD", termsDays: 30, issued, due: issued, status: "issued", notes: [] });
inv("I1", "2026-11-05", 100_000, 1.139); inv("I2", "2026-11-20", 50_000, 1.166);          // Nov: 150,000 L, 172,200 revenue, standard COGS 168,000
const E = (o: any) => L.addExpense({ description: "", recurring: null, ...o });
E({ date: "2026-09-01", category: "people", vendor: "Payroll", amountUsd: 6000, recurring: "monthly" });
E({ date: "2026-06-15", category: "insurance", vendor: "Acme Insurance", amountUsd: 12000, recurring: "annual" });
for (const [d, v] of [["2026-07-10", 1000], ["2026-08-10", 2000], ["2026-10-10", 1800], ["2026-11-10", 4200]] as const) E({ date: d, category: "travel", vendor: "Airline", amountUsd: v });
E({ date: "2026-11-12", category: "marketing", vendor: "LinkedIn", amountUsd: 3000 });

// ---- opex forecast (hand-computed). History = Jun..Nov 2026 (6 months from the first ledger entry). travel [0,1000,2000,0,1800,4200] mean 1500; marketing mean 500.
const F = P.opexForecast({}, NOW), cat = (c: string) => F.categories.find((x) => x.category === c)!;
assert.deepEqual([F.from, F.months, F.byMonth.length], ["2027-01", 12, 12]);
assert.deepEqual([cat("people").total, cat("insurance").total, cat("travel").total, cat("marketing").total], [72000, 5000, 18000, 6000]);   // insurance: annual 12,000 spread over Jun-26..May-27 = 5 months of 2027
assert.equal(F.total, 101000); assert.equal(F.committedTotal, 77000); assert.equal(F.plannedTotal, 0);
assert.deepEqual([F.byMonth[0].total, F.byMonth[4].total, F.byMonth[5].total], [9000, 9000, 8000], "insurance contract ends after May");
assert.equal(F.trailing12Actual, 43000);                                                                                                  // 2026: payroll 4 x 6,000 + insurance 7 x 1,000 + travel 9,000 + marketing 3,000
assert.match(cat("travel").basis, /run-rate of non-recurring spend over 6 month\(s\): \$1500/);
const sig = Math.sqrt(12 * (2476000 + 1500000)); near(F.uncertainty.oneSigma, sig, 0.02); near((F.uncertainty as any).lowTotal, 101000 - sig, 0.02); near((F.uncertainty as any).highTotal, 101000 + sig, 0.02);
// planned additions and inflation
const F2 = P.opexForecast({ adds: [{ category: "people", startMonth: "2027-03", monthlyUsd: 5000, note: "ops hire" }, { category: "marketing", startMonth: "2027-02", oneOffUsd: 15000 }, { category: "bogus", startMonth: "2027-01", monthlyUsd: 1 }] }, NOW);
assert.deepEqual([F2.plannedTotal, F2.total, F2.byMonth[1].planned, F2.byMonth[2].planned], [65000, 166000, 15000, 5000]); assert.ok(F2.notes.some((n) => /unknown categories: bogus/.test(n)));
const F3 = P.opexForecast({ inflationPctAnnual: 12 }, NOW); near(cat("travel").monthly[0].runRate, 1500, 0.005); near(F3.categories.find((c) => c.category === "travel")!.monthly[11].runRate, 1500 * 1.12 ** (11 / 12), 0.01); assert.equal(F3.categories.find((c) => c.category === "people")!.total, 72000, "inflation touches run-rate, not contracts");
assert.equal(P.opexForecast({ from: "2027-06", months: 3 }, NOW).byMonth.map((m) => m.total).join(), "8000,8000,8000"); assert.equal(P.opexForecast({ months: 1 }, NOW).byMonth.length, 1);
// no history: committed and planned only, and says so; short history has no range
const fresh = mkdtempSync(join(tmpdir(), "mbap-plan0-")), keep = process.env.MBAP_DATA_DIR!; process.env.MBAP_DATA_DIR = fresh;
const none = P.opexForecast({ adds: [{ category: "technology", startMonth: "2027-01", monthlyUsd: 400 }] }, NOW); assert.deepEqual([none.total, none.plannedTotal, none.uncertainty.oneSigma], [4800, 4800, null]); assert.ok(none.notes[0].startsWith("No expense history")); process.env.MBAP_DATA_DIR = keep;
// measured agent costs feed the forecast (in a separate data directory, so they do not enter the hand-computed plan below)
{ const keep2 = process.env.MBAP_DATA_DIR!; process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-plan1-"));
  const { recordUsage } = await import("../src/core/usage.js"); for (const [m, c] of [["2026-09", 30], ["2026-10", 60], ["2026-11", 90]] as const) recordUsage({ type: "llm", qty: 1, agent: "x", model: "m", costUsd: c, ts: `${m}-15T10:00:00Z` });
  const F4 = P.opexForecast({ months: 2, agentCostGrowthPctPerMonth: 10 }, NOW), tech = F4.categories.find((c) => c.category === P.TECH)!; near(tech.monthly[0].total, 60 * 1.1, 0.01); near(tech.monthly[1].total, 60 * 1.21, 0.01); assert.match(tech.basis, /trailing 3-month average \$60/);
  process.env.MBAP_DATA_DIR = keep2; }

// ---- capex: threshold, approval, depreciation (straight-line from the month after purchase)
assert.match((P.addCapex({ name: "Printer", category: "it_equipment", amountUsd: 900, date: "2027-01-10" }) as any).error, /below the capitalisation threshold of \$2000.*operating expense/);
assert.equal(P.addCapex({ name: "Printer", category: "it_equipment", amountUsd: 900, date: "2027-01-10" }, true).ok, true); P.removeCapex(P.listCapex()[0].id); assert.equal(P.listCapex().length, 0);
assert.match((P.addCapex({ name: "Scrap", category: "other", amountUsd: 5000, date: "2027-01-10", salvageUsd: 5000 }) as any).error, /salvage value must be below the cost/);
const lap = P.addCapex({ name: "Laptop fleet", category: "it_equipment", amountUsd: 6000, date: "2027-02-10" }); assert.ok(lap.ok && !lap.needsApproval && lap.item.usefulLifeMonths === 36 && lap.item.status === "planned");
const veh = P.addCapex({ name: "Fuel bowser truck", category: "vehicles", amountUsd: 30000, date: "2027-06-01", salvageUsd: 6000, status: "committed" }); assert.ok(veh.ok && veh.needsApproval && veh.item.usefulLifeMonths === 60);
const dead = P.addCapex({ name: "Cancelled kit", category: "other", amountUsd: 9000, date: "2027-03-01" }); assert.ok(dead.ok); assert.equal(P.updateCapex((dead as any).item.id, { status: "cancelled" }), true);
assert.deepEqual(P.listCapex().map((c) => c.name), ["Laptop fleet", "Fuel bowser truck"]); assert.equal(P.listCapex(true).length, 3);
const li = (lap as any).item, vi = (veh as any).item;
near(P.depreciationFor(li, "2027-02"), 0); near(P.depreciationFor(li, "2027-03"), 166.67); near(P.depreciationFor(li, "2030-02"), 166.67); near(P.depreciationFor(li, "2030-03"), 0, 1e-9); near(P.depreciationFor(vi, "2027-07"), 400);
near(P.netBookValue(li, "2027-02"), 6000); near(P.netBookValue(li, "2027-04"), 6000 - 2 * 166.6667, 0.01); near(P.netBookValue(li, "2035-01"), 0, 0.01);   // fully depreciated after 36 months near(P.netBookValue(vi, "2035-01"), 6000, 0.001);
assert.equal(P.netBookValue(li, "2027-01"), 0, "no asset before purchase");
const S = P.capexSchedule("2027-01", 12), row = (m: string) => S.months.find((r) => r.month === m)!;
assert.deepEqual([row("2027-02").capexCash, row("2027-06").capexCash, S.totalCapex], [6000, 30000, 36000]); near(row("2027-03").depreciation, 166.67); near(row("2027-06").depreciation, 166.67); near(row("2027-07").depreciation, 566.67);
near(S.totalDepreciation, 10 * 166.6667 + 6 * 400, 0.05);   // sum of monthly figures rounded to cents near(row("2027-12").netBookValue, (6000 - 10 * 166.6667) + (30000 - 6 * 400), 0.05);
assert.deepEqual(S.items.map((i) => [i.name, i.needsApproval]), [["Laptop fleet", false], ["Fuel bowser truck", true]]);
const SD = P.capexSchedule("2027-01", 12, { delayMonths: 2 }); assert.deepEqual([SD.months.find((r) => r.month === "2027-04")!.capexCash, SD.months.find((r) => r.month === "2027-08")!.capexCash, SD.months.find((r) => r.month === "2027-02")!.capexCash], [6000, 30000, 0]);
assert.equal(P.capexSchedule("2027-01", 12, { scalePct: -50 }).totalCapex, 18000);
const short = P.addCapex({ name: "Short life", category: "other", amountUsd: 12000, date: "2027-01-05", usefulLifeMonths: 12, salvageUsd: 1000 }) as any; near(P.netBookValue(short.item, "2030-01"), 1000, 1e-6); P.removeCapex(short.item.id);

// ---- integrated plan, base: Jan-Mar 2027. Baseline Nov-26 actuals: 150,000 L at 1.148 (revenue 172,200), cost 1.12/L, credit 30 days, cost of capital 8%.
const base3 = { months: 3, baselinePeriod: "2026-11" }, pl = P.planForecast({ ...base3, openingCash: 100000 }, NOW), b = pl.scenarios[0];
assert.deepEqual([b.name, b.assumptions.litresPerMonth, b.assumptions.sellPerLitre, b.assumptions.buyPerLitre, b.assumptions.creditDays], ["Base", 150000, 1.148, 1.12, 30]);
const m0 = b.months[0]; assert.deepEqual([m0.litres, m0.revenue, m0.cogs, m0.grossProfit, m0.opex, m0.ebitda, m0.workingCapitalChange, m0.capex], [150000, 172200, 168000, 4200, 9000, -4800, 0, 0]); assert.equal(m0.financingCost, 1148); assert.equal(m0.freeCashFlow, -5948);
assert.deepEqual([b.months[1].capex, b.months[1].freeCashFlow, b.months[2].depreciation, b.months[2].ebit], [6000, -11948, 166.67, -4966.67]);
assert.deepEqual(b.months.map((m) => m.cash), [94052, 82104, 76156]); assert.deepEqual([b.cash.opening, b.cash.closing, b.cash.lowest, b.cash.lowestMonth, b.cash.monthsBelowZero], [100000, 76156, 76156, "2027-03", 0]);
assert.deepEqual([b.totals.ebitda, b.totals.capex, b.totals.freeCashFlow, b.totals.litres], [-14400, 6000, -23844, 450000]);
const noOpen = P.planForecast(base3, NOW); assert.deepEqual(noOpen.scenarios[0].months.map((m) => m.cash), [-5948, -17896, -23844]); assert.ok(noOpen.notes.some((n) => /Opening cash was not given/.test(n)));
// scenarios, each against hand-computed cash flows
const sc = P.planForecast({ ...base3, openingCash: 20000, scenarios: [{ name: "Base" }, { name: "Growth", litresGrowthPctPerMonth: 10 }, { name: "Slow payers", creditDays: 60 }, { name: "Price up", sellPerLitre: 1.3 }, { name: "Hire", opexAdds: [{ category: "people", startMonth: "2027-02", monthlyUsd: 5000 }] }, { name: "Capex later", capexDelayMonths: 2 }] }, NOW).scenarios;
const S2 = (n: string) => sc.find((s) => s.name === n)!;
near(S2("Growth").months[0].freeCashFlow, -22862.8, 0.05); assert.equal(S2("Growth").months[0].litres, 165000); near(S2("Growth").months[0].workingCapitalChange, 17220, 0.01);
assert.deepEqual([S2("Slow payers").months[0].workingCapitalChange, S2("Slow payers").months[1].workingCapitalChange, S2("Slow payers").months[0].financingCost], [172200, 0, 2296], "slower payment is a one-off cash hit, then steady");
near(S2("Price up").months[0].tax, 0); const tx = P.planForecast({ ...base3, taxRatePct: 20, scenarios: [{ name: "Price up", sellPerLitre: 1.3 }] }, NOW).scenarios[0].months[0]; near(tx.ebitda, 18000, 0.01); near(tx.tax, 3340, 0.01); near(tx.workingCapitalChange, 22800, 0.01); near(tx.freeCashFlow, -9440, 0.01);
assert.deepEqual(S2("Hire").months.map((m) => m.opex), [9000, 14000, 14000]); assert.equal(S2("Hire").assumptions.extraOpexItems, 1); assert.equal(S2("Capex later").totals.capex, 0);
assert.deepEqual([S2("Base").cash.monthsBelowZero, S2("Base").cash.lowestMonth, S2("Base").cash.lowest], [1, "2027-03", -3844], "20,000 opening cash runs out in March");
const cmp = P.planForecast({ ...base3, openingCash: 20000, scenarios: [{ name: "Base" }, { name: "Hire", opexAdds: [{ category: "people", startMonth: "2027-02", monthlyUsd: 5000 }] }] }, NOW).comparison; assert.deepEqual([cmp[1].scenario, cmp[1].ebitdaVsFirst, cmp[0].ebitdaVsFirst], ["Hire", -10000, 0]);
// a volume fall RELEASES working capital (receivables shrink): the cash effect must be visible, not hidden
const small = P.planForecast({ ...base3, openingCash: 20000, scenarios: [{ name: "Base" }, { name: "Smaller", litresPerMonth: 120000 }] }, NOW); const sm = small.scenarios[1];
assert.deepEqual([sm.months[0].workingCapitalChange, sm.months[1].workingCapitalChange, sm.totals.workingCapitalChange], [-34440, 0, -34440]); assert.deepEqual([small.comparison[1].workingCapital, small.comparison[0].workingCapital], [34440, 0]);
assert.ok(sm.totals.ebitda < small.scenarios[0].totals.ebitda && sm.totals.freeCashFlow > small.scenarios[0].totals.freeCashFlow, "lower profit but better cash: exactly the case the notes warn about"); assert.ok(small.notes.some((n) => /releases working capital/.test(n)));
const nosales = P.planForecast({ months: 2, baselinePeriod: "2025-01" }, NOW); assert.ok(nosales.notes.some((n) => /No sales history/.test(n))); assert.equal(nosales.scenarios[0].totals.revenue, 0);
assert.equal(P.planForecast({ months: 99, baselinePeriod: "2026-11" }, NOW).months, 36, "horizon is capped at 36 months");

// ---- budgets and variance (budget built "today" = Dec 2026; reviewed in April 2027)
const bud = P.saveBudget("Budget 2027", 2027, { adds: [{ category: "people", startMonth: "2027-03", monthlyUsd: 5000 }, { category: "marketing", startMonth: "2027-02", oneOffUsd: 15000 }] }, NOW);
assert.deepEqual([bud.year, bud.lines.people.length, bud.lines.people[1], bud.lines.people[2], bud.lines.insurance[4], bud.lines.insurance[5], bud.lines.marketing[1]], [2027, 12, 6000, 11000, 1000, 0, 15500]); assert.deepEqual(bud.capex.map((c) => c.name), ["Laptop fleet", "Fuel bowser truck"]);
const lb = P.listBudgets()[0]; assert.deepEqual([lb.name, lb.opexTotal, lb.capexTotal], ["Budget 2027", 166000, 36000]);
const NOW2 = new Date("2027-04-20T10:00:00Z");
for (const [d, v] of [["2027-01-12", 2500], ["2027-02-12", 2500], ["2027-03-12", 2500], ["2027-04-12", 3500]] as const) E({ date: d, category: "travel", vendor: "Airline", amountUsd: v }); E({ date: "2027-02-20", category: "marketing", vendor: "Agency", amountUsd: 15000 });
P.updateCapex(li.id, { status: "spent" });
const v = P.budgetVsActual("YTD", undefined, NOW2) as any, vl = (c: string) => v.opex.lines.find((l: any) => l.category === c);
assert.deepEqual([v.monthsCovered, v.opex.budget, v.opex.actual, v.opex.variance, v.opex.variancePct], [4, 61000, 54000, -7000, -11.5]);
assert.deepEqual([vl("travel").budget, vl("travel").actual, vl("travel").variance, vl("travel").variancePct], [6000, 11000, 5000, 83.3]); assert.deepEqual([vl("people").variance, vl("marketing").variance, vl("insurance").variance], [-10000, -2000, 0]);
assert.deepEqual([v.opex.lines[0].category, v.opex.lines.at(-1).category], ["travel", "people"], "largest overspend first, largest underspend last"); assert.deepEqual(v.flags, ["travel is $5000 over budget (83.3%)"]);
assert.deepEqual([v.outlook.fullYearBudget, v.outlook.actualPlusRemainingBudget, v.outlook.actualPlusRunRate], [166000, 159000, 162000]); assert.deepEqual(v.capex, { budgetToDate: 6000, spentToDate: 6000, variance: 0 });
assert.match((P.budgetVsActual("2028-03", undefined, NOW2) as any).error, /no budget for 2028/); assert.equal((P.budgetVsActual("2027-02", bud.id, NOW2) as any).monthsCovered, 1);
const bud2 = P.saveBudget("Budget 2027 v2", 2027, {}, NOW); assert.equal(P.listBudgets().length, 2); assert.equal((P.budgetVsActual("YTD", undefined, NOW2) as any).budget.id, bud2.id, "the latest version for the year is used unless one is named");

// ---- tools: staff only; the register and budgets are owner only; schemas strict
const as = (kind: "internal" | "external" | "system", fn: () => Promise<any>) => runCtx.run({ session: { id: "t", actor: { kind }, history: [] }, agentId: "cfo", userMessage: "x" }, fn);
const run = (t: any, i: any) => t.run(i);
const J = (s: string) => JSON.parse(s);
for (const [t, i] of [[T.opexForecastTool, {}], [T.planForecastTool, {}], [T.capexScheduleTool, {}], [T.listCapexTool, {}], [T.listBudgetsTool, {}], [T.budgetVsActualTool, {}]] as any[]) assert.match(await as("external", () => run(t, i)), /REFUSED/, t.name);
for (const [t, i] of [[T.addCapexTool, { name: "Server rack", category: "it_equipment", amountUsd: 5000, date: "2027-05-01", status: "planned", force: false }], [T.updateCapexTool, { id: "x", status: "spent" }], [T.removeCapexTool, { id: "x" }], [T.saveBudgetTool, { name: "Budget X", year: 2028, inflationPctAnnual: 0, adds: [] }]] as any[]) for (const k of ["external", "system"] as const) assert.match(await as(k, () => run(t, i)), /only the owner/, `${t.name} ${k}`);
assert.equal(J(await as("system", () => run(T.opexForecastTool, T.opexForecastTool.parse({ months: 2 })))).months, 2);
assert.equal(J(await as("internal", () => run(T.planForecastTool, T.planForecastTool.parse({ months: 2, baselinePeriod: "2026-11", scenarios: [{ name: "A" }, { name: "B", sellPerLitre: 1.2 }] })))).scenarios.length, 2);
const added = await as("internal", () => run(T.addCapexTool, T.addCapexTool.parse({ name: "Ground power unit", category: "ground_equipment", amountUsd: 25000, date: "2027-09-01" }))); assert.match(added, /^Added CX-.*84 months.*\$297\.62\/month.*at or above \$10000.*request_approval/);
assert.match(await as("internal", () => run(T.addCapexTool, T.addCapexTool.parse({ name: "Mouse", category: "it_equipment", amountUsd: 80, date: "2027-09-01" }))), /^REFUSED: .*below the capitalisation threshold/);
assert.match(await as("internal", () => run(T.addCapexTool, T.addCapexTool.parse({ name: "Mouse", category: "it_equipment", amountUsd: 80, date: "2027-09-01", force: true }))), /^Added CX-/);
const gid = /CX-[a-f0-9]+/.exec(added)![0]; assert.equal(await as("internal", () => run(T.updateCapexTool, { id: gid, status: "cancelled" })), "Updated."); assert.equal(await as("internal", () => run(T.removeCapexTool, { id: gid })), "Removed."); assert.equal(await as("internal", () => run(T.removeCapexTool, { id: gid })), "No such item.");
assert.match(await as("internal", () => run(T.saveBudgetTool, T.saveBudgetTool.parse({ name: "Budget 2028", year: 2028, adds: [{ category: "people", startMonth: "2028-04", monthlyUsd: 4000 }] }))), /^Saved budget BG-.*"Budget 2028" for 2028: opex \$/);
assert.ok(J(await as("system", () => run(T.budgetVsActualTool, T.budgetVsActualTool.parse({ period: "2027-03" })))).budget.year === 2027);
assert.throws(() => T.opexForecastTool.parse({ adds: [{ category: "people", startMonth: "2027-03" }] }), /monthlyUsd or oneOffUsd/); assert.throws(() => T.opexForecastTool.parse({ adds: [{ category: "nonsense", startMonth: "2027-03", monthlyUsd: 5 }] })); assert.throws(() => T.opexForecastTool.parse({ from: "03/2027" })); assert.throws(() => T.planForecastTool.parse({ scenarios: Array.from({ length: 7 }, (_, i) => ({ name: "s" + i })) })); assert.throws(() => T.addCapexTool.parse({ name: "x", category: "it_equipment", amountUsd: 5000, date: "2027-1-1" })); assert.throws(() => T.addCapexTool.parse({ name: "Laptop", category: "spaceship", amountUsd: 5000, date: "2027-01-01" })); assert.throws(() => T.planForecastTool.parse({ taxRatePct: 90 }));

// ---- who has what; reports plan but never change the register or budgets
const cfo = agents.find((a) => a.id === "cfo")!.tools.map((t) => t.name); for (const n of T.planningTools.map((t) => t.name)) assert.ok(cfo.includes(n), n);
for (const a of agents.filter((x) => x.id !== "cfo")) assert.ok(!a.tools.some((t) => ["plan_forecast", "add_capex", "save_budget"].includes(t.name)), `${a.id} has no planning powers`);
let seen: string[] = []; await runReport("cfo", { send: false, run: (async (agent: any) => { seen = agent.tools.map((t: any) => t.name); return { text: "ok" }; }) as any });
for (const n of ["plan_forecast", "plan_opex_forecast", "capex_schedule", "budget_vs_actual", "list_capex"]) assert.ok(seen.includes(n), n); for (const n of ["add_capex", "update_capex", "remove_capex", "save_budget"]) assert.ok(!seen.includes(n), n);
assert.match(getSettings().agents.cfo.report.format, /Plan: opex and capex versus budget year to date, and cash outlook/);
console.log("planning ok"); process.exit(0);
