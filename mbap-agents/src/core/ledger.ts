import { randomBytes } from "node:crypto";
import { loadJson, saveJson } from "./persist.js";
import { invoices } from "../data/store.js";
import { PRICING } from "../knowledge/pricing.js";
import { costForMonth } from "./itcosts.js";

/**
 * Finance engine. Revenue = issued invoices; COGS = actual purchase entries if recorded, else standard cost (partner $1.090 + depot $0.030 per litre);
 * opex = the expense ledger + the MEASURED cost of the agents and infrastructure (same numbers the IT manager reports). All maths is code, in USD.
 */
export const COGS_CATS = ["cogs_fuel", "cogs_logistics", "cogs_depot"] as const;
export const OPEX_CATS = ["people", "technology", "travel", "marketing", "legal_compliance", "office", "insurance", "professional_fees", "finance_costs", "other"] as const;
export const ALL_CATS = [...COGS_CATS, ...OPEX_CATS] as const;
export interface Expense { id: string; date: string; category: (typeof ALL_CATS)[number]; vendor: string; description: string; amountUsd: number; recurring: "monthly" | "annual" | null; endDate?: string; source: "manual" | "import" }
const expenses = () => loadJson<Expense[]>("ledger", []);
export const allExpenses = expenses;
export function addExpense(e: Omit<Expense, "id" | "source"> & { source?: Expense["source"] }): Expense {
  const x: Expense = { id: "EX-" + randomBytes(3).toString("hex"), source: "manual", ...e }; const all = expenses(); all.push(x); saveJson("ledger", all); return x;
}
export function removeExpense(id: string) { const all = expenses(), n = all.filter((x) => x.id !== id); saveJson("ledger", n); return n.length !== all.length; }

export interface Period { label: string; months: string[] }
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
export const addMonths = (month: string, n: number) => { const [y, m] = month.split("-").map(Number); const d = new Date(Date.UTC(y, m - 1 + n, 1)); return ym(d.getUTCFullYear(), d.getUTCMonth() + 1); };
export function parsePeriod(spec: string, now = new Date()): Period {
  const cur = ym(now.getUTCFullYear(), now.getUTCMonth() + 1), s = spec.trim().toLowerCase();
  const range = (a: string, b: string) => { const out: string[] = []; for (let m = a; m <= b; m = addMonths(m, 1)) out.push(m); return out; };
  if (/^\d{4}-\d{2}$/.test(s)) return { label: s, months: [s] };
  let q = /^(\d{4})-q([1-4])$/.exec(s); if (q) { const a = ym(+q[1], (+q[2] - 1) * 3 + 1); return { label: `${q[1]}-Q${q[2]}`, months: range(a, addMonths(a, 2)) }; }
  if (s === "this-month") return { label: cur, months: [cur] };
  if (s === "last-month") { const m = addMonths(cur, -1); return { label: m, months: [m] }; }
  if (s === "last-quarter") { const qn = Math.floor(now.getUTCMonth() / 3), y = qn === 0 ? now.getUTCFullYear() - 1 : now.getUTCFullYear(), qq = qn === 0 ? 4 : qn; const a = ym(y, (qq - 1) * 3 + 1); return { label: `${y}-Q${qq}`, months: range(a, addMonths(a, 2)) }; }
  if (s === "last-12-months") return { label: "last 12 months", months: range(addMonths(cur, -11), cur) };
  let y = /^ytd(?:-(\d{4}))?$/.exec(s); if (y) { const yr = y[1] ? +y[1] : now.getUTCFullYear(), end = yr === now.getUTCFullYear() ? cur : ym(yr, 12); return { label: `YTD ${yr}`, months: range(ym(yr, 1), end) }; }
  throw new Error(`unknown period "${spec}": use 2026-11, 2026-Q4, YTD, YTD-2026, last-month, last-quarter or last-12-months`);
}
export const priorPeriod = (p: Period): Period => ({ label: `prior ${p.months.length} month(s)`, months: p.months.map((m) => addMonths(m, -p.months.length)) });

/** Expense amounts falling in a month: one-offs by date, monthly recurring while active, annual recurring spread over 12 months. */
export function monthExpenses(month: string): (Expense & { monthUsd: number })[] {
  const out: (Expense & { monthUsd: number })[] = [];
  for (const e of expenses()) {
    const start = e.date.slice(0, 7), end = e.endDate?.slice(0, 7);
    if (!e.recurring) { if (start === month) out.push({ ...e, monthUsd: e.amountUsd }); }
    else if (start <= month && (!end || month <= end)) { if (e.recurring === "monthly") out.push({ ...e, monthUsd: e.amountUsd }); else if (month < addMonths(start, 12)) out.push({ ...e, monthUsd: e.amountUsd / 12 }); }
  }
  return out;
}
const r2 = (n: number) => +n.toFixed(2) || 0, r4 = (n: number) => +n.toFixed(4) || 0, pct = (a: number, b: number) => (b ? +(100 * a / b).toFixed(1) : null);

export interface Pnl {
  period: string; months: string[]; litres: number; invoices: number; revenue: number; avgPriceUsdPerLitre: number | null;
  cogs: { basis: "actual" | "standard cost"; lines: { name: string; usd: number }[]; total: number };
  grossProfit: number; grossMarginPct: number | null; grossPerLitre: number | null;
  opex: { lines: { category: string; usd: number; pctRevenue: number | null }[]; total: number };
  ebitda: number; ebitdaMarginPct: number | null; ebitdaPerLitre: number | null; receivablesAtRisk: number; notes: string[];
}
export function pnl(spec: string | Period, now = new Date()): Pnl {
  const p = typeof spec === "string" ? parsePeriod(spec, now) : spec, set = new Set(p.months), notes: string[] = [];
  const inv = [...invoices.values()].filter((v) => v.status !== "draft" && v.issued && set.has(v.issued.slice(0, 7)) && v.currency === "USD");
  const revenue = r2(inv.reduce((t, v) => t + v.amount, 0)), litres = inv.reduce((t, v) => t + v.litres, 0);
  const ex = p.months.flatMap(monthExpenses), cogsActual = ex.filter((e) => (COGS_CATS as readonly string[]).includes(e.category));
  let cogs: Pnl["cogs"];
  if (cogsActual.length) { const by = new Map<string, number>(); for (const e of cogsActual) by.set(e.category, (by.get(e.category) ?? 0) + e.monthUsd); cogs = { basis: "actual", lines: [...by].map(([name, usd]) => ({ name, usd: r2(usd) })), total: r2([...by.values()].reduce((a, b) => a + b, 0)) }; }
  else { const a = litres * PRICING.partner.price, b = litres * PRICING.depotIntoPlane; cogs = { basis: "standard cost", lines: [{ name: `partner fuel and logistics (${PRICING.partner.price}/L)`, usd: r2(a) }, { name: `airport depot and into-plane (${PRICING.depotIntoPlane}/L)`, usd: r2(b) }], total: r2(a + b) }; notes.push("COGS is at standard cost (no purchase invoices recorded): record actual partner and depot invoices for exact margins."); }
  const by = new Map<string, number>();
  for (const e of ex) if (!(COGS_CATS as readonly string[]).includes(e.category)) by.set(e.category, (by.get(e.category) ?? 0) + e.monthUsd);
  let unpricedIt = false; let agentsInfra = 0; for (const m of p.months) { const c = costForMonth(m); agentsInfra += c.totalUsd; if (c.unpriced.length) unpricedIt = true; }
  if (agentsInfra) by.set("agents_and_infrastructure (measured)", agentsInfra); if (unpricedIt) notes.push("Some agent and infrastructure costs have no price yet (IT inventory): that line is understated.");
  const lines = [...by].map(([category, usd]) => ({ category, usd: r2(usd), pctRevenue: pct(usd, revenue) })).sort((a, b) => b.usd - a.usd), opexTotal = r2(lines.reduce((t, l) => t + l.usd, 0));
  if (!inv.length) notes.push("No invoices were issued in this period: revenue is zero."); if (!ex.length && !agentsInfra) notes.push("No expenses recorded for this period: EBITDA is overstated until the ledger is filled.");
  const gross = r2(revenue - cogs.total), ebitda = r2(gross - opexTotal), cutoff = now.getTime() - 45 * 864e5;
  const risk = [...invoices.values()].filter((v) => (v.status === "issued" || v.status === "disputed") && v.due && Date.parse(v.due) < cutoff).reduce((t, v) => t + v.amount, 0);
  return { period: p.label, months: p.months, litres, invoices: inv.length, revenue, avgPriceUsdPerLitre: litres ? r4(revenue / litres) : null, cogs, grossProfit: gross, grossMarginPct: pct(gross, revenue), grossPerLitre: litres ? r4(gross / litres) : null, opex: { lines, total: opexTotal }, ebitda, ebitdaMarginPct: pct(ebitda, revenue), ebitdaPerLitre: litres ? r4(ebitda / litres) : null, receivablesAtRisk: r2(risk), notes };
}
export function pnlCompare(spec: string, now = new Date()) {
  const p = parsePeriod(spec, now), cur = pnl(p, now), prev = pnl(priorPeriod(p), now);
  const d = (a: number, b: number) => ({ abs: r2(a - b), pct: b ? +(100 * (a - b) / Math.abs(b)).toFixed(1) : null });
  return { current: cur, prior: prev, change: { revenue: d(cur.revenue, prev.revenue), litres: d(cur.litres, prev.litres), grossProfit: d(cur.grossProfit, prev.grossProfit), opex: d(cur.opex.total, prev.opex.total), ebitda: d(cur.ebitda, prev.ebitda) } };
}
const money = (n: number) => (n < 0 ? "-" : "") + "$" + Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 0 });
export function pnlMarkdown(x: Pnl, prior?: Pnl): string {
  const col = (cur: string, pr?: string) => (prior ? `| ${cur} | ${pr} |` : `| ${cur} |`), head = prior ? "| | " + x.period + " | " + prior.period + " |\n|---|---|---|" : "| | " + x.period + " |\n|---|---|";
  const row = (name: string, a: number, b?: number, fmt: (n: number) => string = money) => `| ${name} ${col(fmt(a), b === undefined ? "" : fmt(b))}`;
  return [`# P&L ${x.period}`, "", head, row("Litres", x.litres, prior?.litres, (n) => n.toLocaleString("en-US")), row("Revenue", x.revenue, prior?.revenue), row(`COGS (${x.cogs.basis})`, -x.cogs.total, prior ? -prior.cogs.total : undefined), row("Gross profit", x.grossProfit, prior?.grossProfit),
    ...x.opex.lines.map((l) => row(`  ${l.category}`, -l.usd, prior ? -(prior.opex.lines.find((p) => p.category === l.category)?.usd ?? 0) : undefined)), row("EBITDA", x.ebitda, prior?.ebitda),
    "", `Gross margin ${x.grossMarginPct ?? "n/a"}%, EBITDA margin ${x.ebitdaMarginPct ?? "n/a"}%, per litre: gross ${x.grossPerLitre ?? "n/a"}, EBITDA ${x.ebitdaPerLitre ?? "n/a"}. Receivables over 45 days overdue: ${money(x.receivablesAtRisk)}.`, ...x.notes.map((n) => `Note: ${n}`)].join("\n");
}

// ---- price sensitivity
export interface Base { litresPerMonth: number; sellPerLitre: number; buyPerLitre: number; opexPerMonth: number; creditDays: number; costOfCapitalPct: number; elasticity: number }
export interface Delta { price?: number; buy?: number; litresPct?: number; creditDays?: number; opexPct?: number }
export function outcome(b: Base, d: Delta = {}) {
  const sell = b.sellPerLitre + (d.price ?? 0), buy = b.buyPerLitre + (d.buy ?? 0);
  const volume = Math.max(0, b.litresPerMonth * (1 + (d.litresPct ?? 0) / 100) * (1 + b.elasticity * ((d.price ?? 0) / b.sellPerLitre)));
  const revenue = volume * sell, gross = volume * (sell - buy), opex = b.opexPerMonth * (1 + (d.opexPct ?? 0) / 100), ebitda = gross - opex;
  const financing = revenue * ((b.creditDays + (d.creditDays ?? 0)) / 365) * (b.costOfCapitalPct / 100);
  return { litres: Math.round(volume), sellPerLitre: r4(sell), buyPerLitre: r4(buy), marginPerLitre: r4(sell - buy), revenue: r2(revenue), gross: r2(gross), ebitda: r2(ebitda), financing: r2(financing), netAfterFinancing: r2(ebitda - financing) };
}
export function baseFromActuals(spec: string, o: Partial<Base> = {}, now = new Date()): { base: Base; source: string } {
  const p = pnl(spec, now), n = p.months.length || 1;
  const litres = o.litresPerMonth ?? p.litres / n, sell = o.sellPerLitre ?? p.avgPriceUsdPerLitre ?? PRICING.schedule.Y1.sellAvg, buy = o.buyPerLitre ?? (p.litres ? p.cogs.total / p.litres : PRICING.buyCost), opex = o.opexPerMonth ?? p.opex.total / n;
  return { base: { litresPerMonth: litres, sellPerLitre: sell, buyPerLitre: buy, opexPerMonth: opex, creditDays: o.creditDays ?? 30, costOfCapitalPct: o.costOfCapitalPct ?? 8, elasticity: o.elasticity ?? 0 }, source: p.litres ? `actuals for ${p.period}, overridden where given` : "no invoices in that period: defaults from the pricing model plus any overrides" };
}
export function sensitivity(b: Base, opt: { priceDeltas?: number[]; buyDeltas?: number[]; volumePcts?: number[]; creditDaysDeltas?: number[]; opexPcts?: number[] } = {}) {
  const base = outcome(b), sweep = (key: keyof Delta, ds: number[], label: string) => ({ variable: label, rows: ds.map((x) => { const o = outcome(b, { [key]: x }); return { change: x, ebitda: o.ebitda, deltaEbitda: r2(o.ebitda - base.ebitda), netAfterFinancing: o.netAfterFinancing, marginPerLitre: o.marginPerLitre, litres: o.litres }; }) });
  const pd = opt.priceDeltas ?? [-0.05, -0.02, -0.01, 0.01, 0.02, 0.05], bd = opt.buyDeltas ?? [-0.03, -0.01, 0.01, 0.03, 0.05];
  const grid = { rowsPrice: pd, colsBuy: bd, ebitda: pd.map((p) => bd.map((q) => outcome(b, { price: p, buy: q }).ebitda)) };
  const k = (b.creditDays / 365) * (b.costOfCapitalPct / 100), beEbitda = b.buyPerLitre + b.opexPerMonth / (b.litresPerMonth || 1), beNet = (b.buyPerLitre * b.litresPerMonth + b.opexPerMonth) / ((b.litresPerMonth || 1) * (1 - k));
  const unit = b.sellPerLitre - b.buyPerLitre;
  return { base: { ...b, ...base },
    sweeps: [sweep("price", pd, "sell price change (USD/L)"), sweep("buy", bd, "buy cost change (USD/L)"), sweep("litresPct", opt.volumePcts ?? [-30, -20, -10, 10, 20], "volume change (%)"), sweep("creditDays", opt.creditDaysDeltas ?? [-15, 15, 30, 60], "credit days change"), sweep("opexPct", opt.opexPcts ?? [-20, -10, 10, 20], "operating cost change (%)")], grid,
    breakEven: { sellPricePerLitreForEbitdaZero: r4(beEbitda), sellPricePerLitreForNetZero: r4(beNet), pricePointCushionVsNow: r4(b.sellPerLitre - beEbitda), litresPerMonthForEbitdaZero: unit > 0 ? Math.round(b.opexPerMonth / unit) : null, volumeCushionPct: unit > 0 && b.litresPerMonth ? +(100 * (1 - b.opexPerMonth / unit / b.litresPerMonth)).toFixed(1) : null },
    reading: "Elasticity 0 means volume does not react to price (state the assumption). One cent per litre moves monthly EBITDA by litres x $0.01. Financing cost is shown separately (it is below EBITDA)." };
}

// ---- cost analysis and cut scenarios
export function analyzeCosts(spec: string, now = new Date()) {
  const p = parsePeriod(spec, now), cur = pnl(p, now), prev = pnl(priorPeriod(p), now), vendors = new Map<string, { usd: number; cats: Set<string> }>();
  for (const e of p.months.flatMap(monthExpenses)) if (!(COGS_CATS as readonly string[]).includes(e.category)) { const v = vendors.get(e.vendor) ?? { usd: 0, cats: new Set() }; v.usd += e.monthUsd; v.cats.add(e.category); vendors.set(e.vendor, v); }
  const prevBy = new Map(prev.opex.lines.map((l) => [l.category, l.usd])), flags: string[] = [];
  const categories = cur.opex.lines.map((l) => { const was = prevBy.get(l.category) ?? 0, ch = was ? +(100 * (l.usd - was) / was).toFixed(1) : null; if (ch !== null && ch > 15 && l.usd - was > 500) flags.push(`${l.category} grew ${ch}% (+$${r2(l.usd - was)}) versus the prior period`); if (cur.opex.total && l.usd / cur.opex.total > 0.4) flags.push(`${l.category} is ${Math.round(100 * l.usd / cur.opex.total)}% of operating costs`); return { category: l.category, usd: l.usd, shareOfOpexPct: pct(l.usd, cur.opex.total), pctRevenue: l.pctRevenue, priorUsd: r2(was), changePct: ch, perLitre: cur.litres ? r4(l.usd / cur.litres) : null }; });
  for (const [v, x] of vendors) if (x.cats.size > 1) flags.push(`vendor "${v}" appears under several categories (${[...x.cats].join(", ")}): check for overlap`);
  const recurring = expenses().filter((e) => e.recurring && (!e.endDate || e.endDate.slice(0, 7) >= p.months[0])).map((e) => ({ id: e.id, vendor: e.vendor, category: e.category, description: e.description, annualUsd: r2(e.recurring === "annual" ? e.amountUsd : e.amountUsd * 12), billing: e.recurring, since: e.date })).sort((a, b) => b.annualUsd - a.annualUsd || a.vendor.localeCompare(b.vendor));
  return { period: cur.period, litres: cur.litres, revenue: cur.revenue, opexTotal: cur.opex.total, opexPerLitre: cur.litres ? r4(cur.opex.total / cur.litres) : null, opexPctRevenue: pct(cur.opex.total, cur.revenue), priorOpexTotal: prev.opex.total, categories, topVendors: [...vendors].map(([vendor, x]) => ({ vendor, usd: r2(x.usd), categories: [...x.cats] })).sort((a, b) => b.usd - a.usd).slice(0, 10), recurring, flags, dataQuality: cur.notes };
}
export function cutImpact(spec: string, cuts: { category?: string; vendor?: string; cutPct: number }[], oneOffUsd = 0, now = new Date()) {
  const p = parsePeriod(spec, now), n = p.months.length || 1, ex = p.months.flatMap(monthExpenses), cur = pnl(p, now); let monthly = 0; const lines: { target: string; baselineMonthly: number; cutPct: number; savingMonthly: number }[] = [];
  for (const c of cuts) {
    const base = c.vendor ? ex.filter((e) => e.vendor.toLowerCase() === c.vendor!.toLowerCase()).reduce((t, e) => t + e.monthUsd, 0) / n : c.category === "agents_and_infrastructure (measured)" ? (cur.opex.lines.find((l) => l.category === c.category)?.usd ?? 0) / n : ex.filter((e) => e.category === c.category).reduce((t, e) => t + e.monthUsd, 0) / n;
    const save = base * Math.min(100, Math.max(0, c.cutPct)) / 100; monthly += save; lines.push({ target: c.vendor ?? c.category ?? "?", baselineMonthly: r2(base), cutPct: c.cutPct, savingMonthly: r2(save) });
  }
  const m = cur.litres / n, ebitdaM = cur.ebitda / n;
  return { period: cur.period, lines, savingPerMonth: r2(monthly), savingPerYear: r2(monthly * 12), ebitdaPerMonthBefore: r2(ebitdaM), ebitdaPerMonthAfter: r2(ebitdaM + monthly), equivalentCentsPerLitre: m ? +(100 * monthly / m).toFixed(2) : null, paybackMonths: oneOffUsd > 0 && monthly > 0 ? +(oneOffUsd / monthly).toFixed(1) : null, caveat: "Savings are on recorded spend. Check service levels, contracts and notice periods before cutting; the owner decides." };
}
