import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx, isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import { ALL_CATS, addExpense, allExpenses, analyzeCosts, baseFromActuals, cutImpact, parsePeriod, pnl, pnlCompare, pnlMarkdown, sensitivity, removeExpense } from "../core/ledger.js";

const period = z.string().default("last-month").describe("2026-11, 2026-Q4, YTD, YTD-2026, last-month, last-quarter or last-12-months");
const read = <T>(fn: (i: T) => unknown) => async (i: T) => { if (isExternal()) return NOT_FOR_CUSTOMERS; try { return JSON.stringify(fn(i)); } catch (e) { return `Error: ${String((e as Error).message ?? e)}`; } };
const owner = () => ctx()?.session.actor.kind === "internal";

export const generatePnlTool = betaZodTool({
  name: "generate_pnl",
  description: "Profit and loss for a period, computed from issued invoices (revenue, litres), COGS (actual purchase entries, else standard cost: partner $1.090 + depot $0.030 per litre), the expense ledger and the measured cost of the agents and infrastructure. Returns the numbers, a ready-to-send markdown table, and data-quality notes you must mention. With compare=true it also gives the prior equal period and the changes. All figures USD. Never recompute these yourself.",
  inputSchema: z.object({ period, compare: z.boolean().default(true) }),
  run: read((i: any) => { if (!i.compare) { const p = pnl(i.period); return { pnl: p, markdown: pnlMarkdown(p) }; } const c = pnlCompare(i.period); return { ...c, markdown: pnlMarkdown(c.current, c.prior) }; }),
});
export const runSensitivityTool = betaZodTool({
  name: "run_sensitivity",
  description: "Sensitivity analysis on prices and costs. Baseline = actuals of a period (litres per month, realised sell price, cost per litre, operating cost) unless you override. Returns monthly EBITDA and net-after-financing for price changes, buy-cost changes, volume, credit days and operating cost, a price x buy-cost grid, and break-even prices and volumes. Say the elasticity assumption (0 = volume ignores price; ask the owner or use a stated assumption such as -1.5).",
  inputSchema: z.object({
    fromPeriod: z.string().default("last-quarter"), litresPerMonth: z.number().positive().optional(), sellPerLitre: z.number().positive().optional(), buyPerLitre: z.number().positive().optional(), opexPerMonth: z.number().nonnegative().optional(),
    creditDays: z.number().int().min(0).max(180).optional(), costOfCapitalPct: z.number().min(0).max(40).optional(), elasticity: z.number().min(-5).max(0).optional(),
    priceDeltas: z.array(z.number()).max(12).optional().describe("USD per litre, e.g. [-0.02,-0.01,0.01]"), buyDeltas: z.array(z.number()).max(12).optional(),
  }),
  run: read((i: any) => { const { base, source } = baseFromActuals(i.fromPeriod, i); return { baselineSource: source, ...sensitivity(base, { priceDeltas: i.priceDeltas, buyDeltas: i.buyDeltas }) }; }),
});
export const analyzeCostsTool = betaZodTool({
  name: "analyze_costs",
  description: "Operating cost review for a period: categories with share, change versus the prior period and cost per litre; top vendors; recurring commitments with annual cost; automatic flags (fast growth, concentration, vendor overlap) and data-quality notes. Use it as the factual basis for cost-cut suggestions.",
  inputSchema: z.object({ period }),
  run: read((i: any) => analyzeCosts(i.period)),
});
export const costCutImpactTool = betaZodTool({
  name: "cost_cut_impact",
  description: "Exact effect of a proposed cost cut on EBITDA: give categories or vendors with a cut percentage (and optional one-off cost to achieve it). Returns monthly and yearly saving, EBITDA before/after, the equivalent cents per litre, and payback. Use it for every cut you suggest and show the owner the numbers.",
  inputSchema: z.object({ period, cuts: z.array(z.object({ category: z.enum([...ALL_CATS, "agents_and_infrastructure (measured)"]).optional(), vendor: z.string().optional(), cutPct: z.number().min(0).max(100) }).refine((c) => c.category || c.vendor, "category or vendor")).min(1).max(10), oneOffUsd: z.number().nonnegative().default(0) }),
  run: read((i: any) => cutImpact(i.period, i.cuts, i.oneOffUsd)),
});
export const recordExpenseTool = betaZodTool({
  name: "record_expense",
  description: "Record an operating expense or an actual purchase cost in the ledger, only when the owner gives it to you. recurring: 'monthly' repeats each month from the date until endDate; 'annual' is spread over 12 months. Do NOT record agent, model, hosting or software costs for the agent infrastructure here: those are measured by the IT manager and already in the P&L.",
  inputSchema: z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), category: z.enum(ALL_CATS), vendor: z.string().min(2).max(80), description: z.string().max(200), amountUsd: z.number().positive(), recurring: z.enum(["monthly", "annual"]).nullable().default(null), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
  run: async (i: any) => (owner() ? `Recorded ${addExpense(i).id}.` : "REFUSED: only the owner can change the ledger."),
});
export const listExpensesTool = betaZodTool({
  name: "list_expenses",
  description: "Ledger entries (one-off and recurring) with ids, optionally for one category.",
  inputSchema: z.object({ category: z.enum(ALL_CATS).optional() }),
  run: read((i: any) => allExpenses().filter((e) => !i.category || e.category === i.category).slice(-100)),
});
export const removeExpenseTool = betaZodTool({
  name: "remove_expense",
  description: "Delete a ledger entry by id (a mistake the owner pointed out).",
  inputSchema: z.object({ id: z.string() }),
  run: async (i: any) => (owner() ? (removeExpense(i.id) ? "Removed." : "No such entry.") : "REFUSED: only the owner can change the ledger."),
});
export const financeTools = [generatePnlTool, runSensitivityTool, analyzeCostsTool, costCutImpactTool, recordExpenseTool, listExpensesTool, removeExpenseTool];
void parsePeriod;
