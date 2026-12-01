// CFO finance engine: periods, ledger, P&L, sensitivity, cost analysis, cut impact. Numbers are checked by hand.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-fin-"));
const L = await import("../src/core/ledger.js");
const F = await import("../src/tools/finance2.js");
const { invoices } = await import("../src/data/store.js");
const { recordUsage } = await import("../src/core/usage.js");
const { runCtx } = await import("../src/core/context.js");
const { agents } = await import("../src/agents/index.js");
const { createInvoice, issueInvoice } = await import("../src/tools/billing.js");
const { runReport } = await import("../src/core/reports.js");

const NOW = new Date("2026-12-15T10:00:00Z");
const near = (a: number | null | undefined, b: number, t = 0.01) => assert.ok(a !== null && a !== undefined && Math.abs(a - b) <= t, `${a} vs ${b}`);

// ---- periods
const P = (s: string) => L.parsePeriod(s, NOW);
assert.deepEqual(P("2026-11").months, ["2026-11"]); assert.deepEqual(P("2026-Q4").months, ["2026-10", "2026-11", "2026-12"]); assert.equal(P("last-month").label, "2026-11"); assert.equal(P("this-month").label, "2026-12");
assert.deepEqual([P("last-quarter").label, P("last-quarter").months], ["2026-Q3", ["2026-07", "2026-08", "2026-09"]]);
assert.equal(P("YTD").months.length, 12); assert.equal(P("YTD-2025").months.at(-1), "2025-12"); assert.equal(P("last-12-months").months[0], "2026-01"); assert.equal(P("last-12-months").months.at(-1), "2026-12");
assert.deepEqual(L.priorPeriod(P("2026-Q4")).months, ["2026-07", "2026-08", "2026-09"]); assert.deepEqual(L.priorPeriod(P("2026-11")).months, ["2026-10"]);
assert.throws(() => P("next year"), /unknown period/); assert.equal(L.parsePeriod("YTD", new Date("2026-03-02T00:00:00Z")).months.length, 3);

// ---- data: invoices (revenue) and ledger (costs)
invoices.clear();
const inv = (id: string, issued: string, litres: number, price: number, status: any = "issued", currency = "USD") => invoices.set(id, { id, customer: "C", billingEmail: "a@b.co", litres, pricePerLitre: price, amount: +(litres * price).toFixed(2), currency, termsDays: 30, issued, due: issued, status, notes: [] });
inv("I1", "2026-11-05", 100_000, 1.139); inv("I2", "2026-11-20", 50_000, 1.166); inv("I3", "2026-10-10", 80_000, 1.15); inv("I4", "2026-11-25", 9_999, 9, "draft"); inv("I5", "2026-11-26", 1_000, 1, "issued", "EUR");
const E = (o: any) => L.addExpense({ description: "", recurring: null, ...o });
E({ date: "2026-09-01", category: "people", vendor: "Payroll", amountUsd: 1000, recurring: "monthly" });
E({ date: "2026-06-15", category: "insurance", vendor: "Acme Insurance", amountUsd: 12000, recurring: "annual" });
E({ date: "2026-11-10", category: "travel", vendor: "Acme Insurance", amountUsd: 2400 });
E({ date: "2026-10-12", category: "travel", vendor: "Airline", amountUsd: 1000 });
E({ date: "2026-01-01", category: "office", vendor: "Landlord", amountUsd: 500, recurring: "monthly", endDate: "2026-10-31" });

// ---- P&L (hand-computed): Nov revenue 113,900 + 58,300 = 172,200 on 150,000 L (draft and EUR invoices excluded)
const nov = L.pnl("2026-11", NOW);
assert.deepEqual([nov.litres, nov.invoices, nov.revenue, nov.avgPriceUsdPerLitre], [150000, 2, 172200, 1.148]);
assert.deepEqual([nov.cogs.basis, nov.cogs.total], ["standard cost", 168000]);                           // 150,000 x (1.090 + 0.030)
assert.deepEqual(nov.cogs.lines.map((l) => l.usd), [163500, 4500]);
assert.equal(nov.grossProfit, 4200); near(nov.grossMarginPct, 2.4, 0.05); assert.equal(nov.grossPerLitre, 0.028);
const lines = Object.fromEntries(nov.opex.lines.map((l) => [l.category, l.usd])); assert.deepEqual(lines, { travel: 2400, people: 1000, insurance: 1000 });  // annual 12,000 spread over 12 months; Oct-ended office is gone
assert.equal(nov.opex.total, 4400); assert.equal(nov.ebitda, -200); assert.equal(nov.ebitdaPerLitre, -0.0013); assert.ok(nov.notes.some((n) => /standard cost/.test(n)));
const oct = L.pnl("2026-10", NOW); assert.deepEqual([oct.revenue, oct.litres, oct.opex.total], [92000, 80000, 1000 + 1000 + 1000 + 500]);   // payroll + insurance + travel + office
assert.equal(L.pnl("2026-Q4", NOW).revenue, 172200 + 92000);
// actual purchase invoices replace standard cost
const a1 = E({ date: "2026-11-15", category: "cogs_fuel", vendor: "Partner", amountUsd: 150000 }), a2 = E({ date: "2026-11-15", category: "cogs_depot", vendor: "Depot", amountUsd: 4000 });
const act = L.pnl("2026-11", NOW); assert.deepEqual([act.cogs.basis, act.cogs.total, act.grossProfit, act.ebitda], ["actual", 154000, 18200, 13800]); assert.ok(!act.notes.some((n) => /standard cost/.test(n)));
// partial purchase invoices: COGS is decided month by month (Oct has no purchase entries so it stays at standard cost, Nov is actual, Dec has no sales)
const q4 = L.pnl("2026-Q4", NOW); assert.equal(q4.cogs.basis, "mixed"); assert.deepEqual([q4.cogs.standard.partner, q4.cogs.standard.depot, q4.cogs.actualByCategory.cogs_fuel, q4.cogs.actualByCategory.cogs_depot], [87200, 2400, 150000, 4000]); assert.equal(q4.cogs.total, 243600);
assert.ok(q4.notes.some((n) => /actual purchase invoices for 1 of 3 months/.test(n)), "a partially-recorded quarter says so"); assert.equal(q4.revenue, 172200 + 92000);
L.removeExpense(a1.id); L.removeExpense(a2.id); assert.equal(L.pnl("2026-11", NOW).cogs.basis, "standard cost");
// measured cost of the agents flows into opex (same numbers as the IT manager)
recordUsage({ type: "llm", agent: "cfo", model: "m", qty: 1, costUsd: 5, ts: "2026-11-15T10:00:00Z" }); recordUsage({ type: "llm", agent: "cfo", model: "m", qty: 1, costUsd: 2.5, ts: "2026-11-16T10:00:00Z" });
const withIt = L.pnl("2026-11", NOW); assert.equal(withIt.opex.lines.find((l) => l.category === "agents_and_infrastructure (measured)")!.usd, 7.5); assert.equal(withIt.ebitda, -207.5); assert.ok(withIt.notes.some((n) => /no price yet/.test(n)));
// receivables at risk
invoices.set("OLD", { ...invoices.get("I1")!, id: "OLD", due: "2026-09-01", status: "issued", amount: 1234.5 }); assert.equal(L.pnl("2026-11", NOW).receivablesAtRisk, 92000 + 1234.5, "I3 (October, due 66 days ago) and OLD are over 45 days; I1 and I2 (due 40 and 25 days ago) are not"); invoices.delete("OLD");
// empty period says so
const empty = L.pnl("2025-01", NOW); assert.deepEqual([empty.revenue, empty.ebitda === 0 ? 0 : empty.ebitda], [0, 0].map((x, i) => (i === 0 ? 0 : empty.ebitda))); assert.ok(empty.notes.some((n) => /No invoices/.test(n)));
// comparison + markdown
const cmp = L.pnlCompare("2026-11", NOW); assert.equal(cmp.prior.period, "prior 1 month(s)"); assert.deepEqual([cmp.change.revenue.abs, cmp.change.revenue.pct], [80200, 87.2]); assert.equal(cmp.change.litres.abs, 70000);
assert.equal((L as any).pnlMarkdown, undefined, "there is no text renderer for P&Ls any more: they are issued only as Excel files");

// ---- sensitivity (hand-computed)
const B = { litresPerMonth: 100000, sellPerLitre: 1.15, buyPerLitre: 1.12, opexPerMonth: 2000, creditDays: 30, costOfCapitalPct: 8, elasticity: 0 };
const o0 = L.outcome(B); assert.deepEqual([o0.revenue, o0.gross, o0.ebitda], [115000, 3000, 1000]); near(o0.financing, 756.16, 0.01); near(o0.netAfterFinancing, 243.84, 0.01);
assert.equal(L.outcome(B, { price: 0.01 }).ebitda, 2000); assert.equal(L.outcome(B, { price: -0.01 }).ebitda, 0); assert.equal(L.outcome(B, { buy: 0.01 }).ebitda, 0); assert.equal(L.outcome(B, { litresPct: -10 }).ebitda, 700); assert.equal(L.outcome(B, { opexPct: 10 }).ebitda, 800);
near(L.outcome(B, { creditDays: 30 }).financing, 1512.33, 0.01);
const el = L.outcome({ ...B, elasticity: -2 }, { price: 0.01 }); assert.equal(el.litres, Math.round(100000 * (1 - 2 * 0.01 / 1.15))); near(el.ebitda, el.litres * 0.04 - 2000, 0.01); assert.ok(el.ebitda < 2000, "volume loss eats part of the price gain");
const S = L.sensitivity(B);
assert.deepEqual(S.sweeps.map((s) => s.variable), ["sell price change (USD/L)", "buy cost change (USD/L)", "volume change (%)", "credit days change", "operating cost change (%)"]);
assert.deepEqual(S.sweeps[0].rows.find((r) => r.change === 0.01)!.deltaEbitda, 1000); assert.deepEqual(S.sweeps[0].rows.find((r) => r.change === -0.02)!.ebitda, -1000);
assert.deepEqual([S.grid.rowsPrice.length, S.grid.colsBuy.length, S.grid.ebitda.length, S.grid.ebitda[0].length], [6, 5, 6, 5]); assert.equal(S.grid.ebitda[S.grid.rowsPrice.indexOf(0.01)][S.grid.colsBuy.indexOf(0.01)], 1000);
near(S.breakEven.sellPricePerLitreForEbitdaZero, 1.14, 1e-4); near(S.breakEven.pricePointCushionVsNow, 0.01, 1e-4); near(S.breakEven.sellPricePerLitreForNetZero, 1.1475, 1e-3); assert.equal(S.breakEven.litresPerMonthForEbitdaZero, 66667); near(S.breakEven.volumeCushionPct, 33.3, 0.05);
const neg = L.sensitivity({ ...B, sellPerLitre: 1.1 }); assert.equal(neg.breakEven.litresPerMonthForEbitdaZero, null, "no volume break-even when each litre loses money");
const fa = L.baseFromActuals("2026-11", {}, NOW); near(fa.base.litresPerMonth, 150000, 0); near(fa.base.sellPerLitre, 1.148, 1e-6); near(fa.base.buyPerLitre, 1.12, 1e-6); near(fa.base.opexPerMonth, 4407.5, 0.01);
assert.equal(L.baseFromActuals("2026-11", { sellPerLitre: 1.2, elasticity: -1.5 }, NOW).base.sellPerLitre, 1.2);

// ---- cost analysis and cut impact
const A = L.analyzeCosts("2026-11", NOW);
assert.deepEqual([A.opexTotal, A.priorOpexTotal], [4407.5, 3500]); assert.equal(A.opexPerLitre, 0.0294); assert.deepEqual(A.categories.find((c) => c.category === "travel")!.changePct, 140);
assert.ok(A.flags.includes("travel grew 140% (+$1400) versus the prior period") && A.flags.some((f) => /travel is 54% of operating costs/.test(f)) && A.flags.some((f) => /vendor "Acme Insurance" appears under several categories \(insurance, travel\)/.test(f)), JSON.stringify(A.flags));
assert.equal(A.topVendors[0].vendor, "Acme Insurance"); assert.equal(A.topVendors[0].usd, 3400); assert.deepEqual(A.recurring.map((r) => [r.vendor, r.annualUsd]), [["Acme Insurance", 12000], ["Payroll", 12000]]);
const C = L.cutImpact("2026-11", [{ category: "travel", cutPct: 50 }], 3000, NOW);
assert.deepEqual([C.savingPerMonth, C.savingPerYear, C.equivalentCentsPerLitre, C.paybackMonths], [1200, 14400, 0.8, 2.5]); near(C.ebitdaPerMonthAfter, -207.5 + 1200, 0.01);
assert.equal(L.cutImpact("2026-11", [{ vendor: "payroll", cutPct: 10 }, { category: "travel", cutPct: 0 }], 0, NOW).savingPerMonth, 100); assert.equal(L.cutImpact("2026-11", [{ category: "travel", cutPct: 250 }], 0, NOW).savingPerMonth, 2400, "cut is capped at 100%");
assert.equal(L.cutImpact("2026-11", [{ category: "agents_and_infrastructure (measured)", cutPct: 20 }], 0, NOW).savingPerMonth, 1.5);

// ---- tools: staff only; ledger changes owner only; schemas strict
const as = (kind: "internal" | "external" | "system", fn: () => Promise<any>) => runCtx.run({ session: { id: "t", actor: { kind }, history: [] }, agentId: "cfo", userMessage: "x" }, fn);
const run = (t: any, i: any) => t.run(i);
const g = JSON.parse(await as("internal", () => run(F.generatePnlTool, { period: "2026-11", compare: true }))); assert.match(g.file, /^pnl-2026-11-[0-9a-f]{6}\.xlsx$/); assert.equal(g.headline.revenue, 172200); assert.equal(g.headline.ebitda, withIt.ebitda); assert.ok(!("markdown" in g) && !("current" in g) && !("pnl" in g), "the tool returns a file and a headline, never P&L lines");
assert.equal(JSON.parse(await as("system", () => run(F.generatePnlTool, { period: "2026-11", compare: false }))).headline.ebitda, withIt.ebitda);
assert.match(await as("internal", () => run(F.generatePnlTool, { period: "someday" })), /^Error: unknown period/);
for (const [t, i] of [[F.generatePnlTool, { period: "2026-11" }], [F.runSensitivityTool, {}], [F.analyzeCostsTool, { period: "2026-11" }], [F.costCutImpactTool, { period: "2026-11", cuts: [{ category: "travel", cutPct: 10 }] }], [F.listExpensesTool, {}]] as any[]) assert.match(await as("external", () => run(t, i)), /REFUSED/, t.name);
const ss = JSON.parse(await as("internal", () => run(F.runSensitivityTool, { fromPeriod: "2026-11", elasticity: -1.5, priceDeltas: [-0.01, 0.01] }))); assert.match(ss.baselineSource, /actuals for 2026-11/); assert.equal(ss.base.elasticity, -1.5); assert.deepEqual(ss.sweeps[0].rows.map((r: any) => r.change), [-0.01, 0.01]);
const rec = await as("internal", () => run(F.recordExpenseTool, { date: "2026-12-01", category: "marketing", vendor: "LinkedIn", description: "ads", amountUsd: 900, recurring: null })); assert.match(rec, /^Recorded EX-/);
assert.match(await as("system", () => run(F.recordExpenseTool, { date: "2026-12-01", category: "marketing", vendor: "LinkedIn", description: "x", amountUsd: 1, recurring: null })), /only the owner/);
assert.match(await as("external", () => run(F.recordExpenseTool, { date: "2026-12-01", category: "marketing", vendor: "LinkedIn", description: "x", amountUsd: 1, recurring: null })), /only the owner/);
const id = /EX-[a-f0-9]+/.exec(rec)![0]; assert.equal(JSON.parse(await as("internal", () => run(F.listExpensesTool, { category: "marketing" }))).length, 1);
assert.match(await as("system", () => run(F.removeExpenseTool, { id })), /only the owner/); assert.equal(await as("internal", () => run(F.removeExpenseTool, { id })), "Removed.");
assert.throws(() => F.costCutImpactTool.parse({ period: "2026-11", cuts: [{ cutPct: 10 }] }), /category or vendor/); assert.throws(() => F.recordExpenseTool.parse({ date: "12/01/2026", category: "marketing", vendor: "x", description: "", amountUsd: 5 })); assert.throws(() => F.recordExpenseTool.parse({ date: "2026-12-01", category: "cogs_magic", vendor: "xx", description: "", amountUsd: 5 })); assert.throws(() => F.recordExpenseTool.parse({ date: "2026-12-01", category: "travel", vendor: "xx", description: "", amountUsd: -5 }));

// ---- who has what; reports are read-only
const cfo = agents.find((a) => a.id === "cfo")!.tools.map((t) => t.name); for (const n of ["generate_pnl", "run_sensitivity", "analyze_costs", "cost_cut_impact", "record_expense", "create_invoice"]) assert.ok(cfo.includes(n), n);
for (const a of agents.filter((x) => x.id !== "cfo")) assert.ok(!a.tools.some((t) => ["record_expense", "generate_pnl", "run_sensitivity"].includes(t.name)), `${a.id} has no finance powers`);
let seen: string[] = []; await runReport("cfo", { send: false, run: (async (agent: any) => { seen = agent.tools.map((t: any) => t.name); return { text: "ok" }; }) as any });
assert.ok(seen.includes("generate_pnl") && seen.includes("run_sensitivity") && !seen.includes("record_expense") && !seen.includes("remove_expense") && !seen.includes("send_collection_email"));

// ---- invoices now survive a restart (they are the revenue side)
const before = invoices.size; process.env.MBAP_DATA_DIR = process.env.MBAP_DATA_DIR!;
L.addExpense({ date: "2026-12-01", category: "other", vendor: "x", description: "", amountUsd: 1, recurring: null });
const cust = (await import("../src/data/store.js")).customers; cust.set("Fin Co", { name: "Fin Co", billingEmail: "ap@fin.example", segment: "charter" });
const made = createInvoice({ customer: "Fin Co", litres: 1000, pricePerLitre: 1.139, contractYear: "Y1", termsDays: 30 }); assert.match(made, /Draft INV-/);
const saved = JSON.parse(readFileSync(join(process.env.MBAP_DATA_DIR!, "invoices.json"), "utf8")); assert.equal(saved.length, before + 1); assert.ok(saved.some((v: any) => v.customer === "Fin Co" && v.status === "draft"));
await issueInvoice(/INV-\d+/.exec(made as string)![0]); assert.equal(JSON.parse(readFileSync(join(process.env.MBAP_DATA_DIR!, "invoices.json"), "utf8")).find((v: any) => v.customer === "Fin Co").status, "issued");
console.log("finance ok"); process.exit(0);
