import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx, isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import { OPEX_CATS } from "../core/ledger.js";
import { CAPEX_APPROVAL, CAPEX_CATS, CAPEX_THRESHOLD, TECH, addCapex, budgetVsActual, capexSchedule, listBudgets, listCapex, nextMonth, opexForecast, planForecast, removeCapex, saveBudget, updateCapex } from "../core/planning.js";

const read = <T>(fn: (i: T) => unknown) => async (i: T) => { if (isExternal()) return NOT_FOR_CUSTOMERS; try { return JSON.stringify(fn(i)); } catch (e) { return `Error: ${String((e as Error).message ?? e)}`; } };
const owner = () => ctx()?.session.actor.kind === "internal";
const OWNER_ONLY = "REFUSED: only the owner can change plans, budgets and the capex register.";
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD"), month = z.string().regex(/^\d{4}-\d{2}$/, "YYYY-MM");
const cat = z.enum([...OPEX_CATS, TECH] as [string, ...string[]]);
const add = z.object({ category: cat, startMonth: month, endMonth: month.optional(), monthlyUsd: z.number().nonnegative().optional(), oneOffUsd: z.number().nonnegative().optional(), note: z.string().max(120).optional() }).refine((a) => a.monthlyUsd || a.oneOffUsd, "monthlyUsd or oneOffUsd");

export const opexForecastTool = betaZodTool({
  name: "plan_opex_forecast",
  description: "Forecast operating expenses month by month for the next N months (default 12), by category: committed (recurring contracts in the ledger) + run-rate (average non-recurring spend over the last 6 complete months) + planned additions you specify (a hire, a campaign, a new tool: category, start month, monthly or one-off amount) + inflation on run-rate. Agents and infrastructure use the measured cost. Returns totals, the trailing-12-month actual for comparison, and an uncertainty range when there is history. Use it for any question about future operating costs; never project costs yourself.",
  inputSchema: z.object({ from: month.optional().describe("First month; default next month"), months: z.number().int().min(1).max(36).default(12), inflationPctAnnual: z.number().min(0).max(50).default(0), adds: z.array(add).max(30).default([]), agentCostGrowthPctPerMonth: z.number().min(0).max(30).default(0) }),
  run: read((i: any) => opexForecast(i)),
});
export const planForecastTool = betaZodTool({
  name: "plan_forecast",
  description: "Integrated plan for the next N months: litres, revenue, COGS, gross profit, opex (forecast), EBITDA, depreciation, EBIT, financing cost, tax, capex, working capital and free cash flow, month by month, with the cash balance if you give openingCash (otherwise the cumulative change). Baseline = actuals of baselinePeriod (default last quarter). Run several scenarios in one call (name + overrides for volume, growth, sell price, buy cost, credit and payable days, opex inflation, extra opex items, capex delay or scale) and get a comparison with the lowest cash point. Cash and profit can move in opposite directions (a volume fall releases working capital, growth absorbs it): always show EBITDA and the working-capital effect together, and never present a downside as 'better for cash' without saying why. ALWAYS list the assumptions you used; ask the owner for opening cash, volume growth and any planned hires or capex you do not know.",
  inputSchema: z.object({ from: month.optional(), months: z.number().int().min(1).max(36).default(12), openingCash: z.number().optional(), baselinePeriod: z.string().default("last-quarter"), costOfCapitalPct: z.number().min(0).max(40).default(8), taxRatePct: z.number().min(0).max(60).default(0),
    scenarios: z.array(z.object({ name: z.string().max(40), litresPerMonth: z.number().positive().optional(), litresGrowthPctPerMonth: z.number().min(-20).max(30).optional(), sellPerLitre: z.number().positive().optional(), buyPerLitre: z.number().positive().optional(), creditDays: z.number().int().min(0).max(180).optional(), payableDays: z.number().int().min(0).max(120).optional(), opexInflationPctAnnual: z.number().min(0).max(50).optional(), opexAdds: z.array(add).max(30).optional(), capexDelayMonths: z.number().int().min(0).max(24).optional(), capexScalePct: z.number().min(-90).max(300).optional(), agentCostGrowthPctPerMonth: z.number().min(0).max(30).optional() })).max(6).default([]) }),
  run: read((i: any) => planForecast(i)),
});
export const addCapexTool = betaZodTool({
  name: "add_capex",
  description: `Add a capital expenditure item to the capex register (an asset bought once and used for years): name, category, amount, date, useful life (defaults by category), salvage value, status (planned | committed | spent). Items below the capitalisation threshold ($${CAPEX_THRESHOLD()}) are operating expenses: it refuses them (use record_expense) unless the owner explicitly says to capitalise. At or above $${CAPEX_APPROVAL()} the result says owner approval is needed: call request_approval before treating it as committed. Only the owner can change the register.`,
  inputSchema: z.object({ name: z.string().min(3).max(120), category: z.enum(CAPEX_CATS), amountUsd: z.number().positive(), date: ymd, usefulLifeMonths: z.number().int().min(6).max(240).optional(), salvageUsd: z.number().nonnegative().optional(), status: z.enum(["planned", "committed", "spent"]).default("planned"), vendor: z.string().max(80).optional(), notes: z.string().max(200).optional(), force: z.boolean().default(false) }),
  run: async (i: any) => { if (!owner()) return OWNER_ONLY; const { force, ...c } = i; const r = addCapex(c, force); return r.ok ? `Added ${r.item.id}: ${r.item.name}, $${r.item.amountUsd}, ${r.item.usefulLifeMonths} months, depreciation $${((r.item.amountUsd - r.item.salvageUsd) / r.item.usefulLifeMonths).toFixed(2)}/month from the month after purchase.${r.needsApproval ? ` This is at or above $${CAPEX_APPROVAL()}: ask the owner to approve it (request_approval) before it is committed.` : ""}` : `REFUSED: ${r.error}`; },
});
export const updateCapexTool = betaZodTool({ name: "update_capex", description: "Change a capex item's status (planned, committed, spent, cancelled), date, amount, life or notes. Owner only.", inputSchema: z.object({ id: z.string(), status: z.enum(["planned", "committed", "spent", "cancelled"]).optional(), date: ymd.optional(), amountUsd: z.number().positive().optional(), usefulLifeMonths: z.number().int().min(6).max(240).optional(), notes: z.string().max(200).optional() }), run: async (i: any) => { if (!owner()) return OWNER_ONLY; const { id, ...p } = i; return updateCapex(id, p) ? "Updated." : "No such item."; } });
export const removeCapexTool = betaZodTool({ name: "remove_capex", description: "Delete a capex item entered by mistake. Owner only.", inputSchema: z.object({ id: z.string() }), run: async (i: any) => (owner() ? (removeCapex(i.id) ? "Removed." : "No such item.") : OWNER_ONLY) });
export const capexScheduleTool = betaZodTool({
  name: "capex_schedule",
  description: "The capex register with the cash outflow, depreciation and net book value month by month for the next N months, plus each item's monthly depreciation and whether it needs owner approval. Optional delay or scale to test timing.",
  inputSchema: z.object({ from: month.optional(), months: z.number().int().min(1).max(60).default(12), delayMonths: z.number().int().min(0).max(24).default(0), scalePct: z.number().min(-90).max(300).default(0) }),
  run: read((i: any) => capexSchedule(i.from ?? nextMonth(), i.months, { delayMonths: i.delayMonths, scalePct: i.scalePct })),
});
export const listCapexTool = betaZodTool({ name: "list_capex", description: "All capex items (optionally including cancelled).", inputSchema: z.object({ includeCancelled: z.boolean().default(false) }), run: read((i: any) => listCapex(i.includeCancelled)) });
export const saveBudgetTool = betaZodTool({
  name: "save_budget",
  description: "Save the current opex forecast for a calendar year as a named budget version (12 monthly numbers per category), together with that year's planned capex. The owner approves budgets: only call this when the owner asked for it, and give the assumptions (inflation, planned additions) so they are recorded. Earlier versions are kept.",
  inputSchema: z.object({ name: z.string().min(3).max(60), year: z.number().int().min(2025).max(2035), inflationPctAnnual: z.number().min(0).max(50).default(0), adds: z.array(add).max(30).default([]), assumptions: z.string().max(300).optional() }),
  run: async (i: any) => { if (!owner()) return OWNER_ONLY; try { const b = saveBudget(i.name, i.year, { inflationPctAnnual: i.inflationPctAnnual, adds: i.adds, assumptions: i.assumptions }); return `Saved budget ${b.id} "${b.name}" for ${b.year}: opex $${Object.values(b.lines).flat().reduce((a, c) => a + c, 0).toFixed(0)}, capex $${b.capex.reduce((t, c) => t + c.amountUsd, 0).toFixed(0)}.`; } catch (e) { return `Error: ${String((e as Error).message ?? e)}`; } },
});
export const listBudgetsTool = betaZodTool({ name: "list_budgets", description: "Saved budget versions with year, totals and assumptions.", inputSchema: z.object({}), run: read(() => listBudgets()) });
export const budgetVsActualTool = betaZodTool({
  name: "budget_vs_actual",
  description: "Compare a period's actual opex with the budget (latest version for the year unless budgetId is given): per category budget, actual, variance (positive = overspend) and %, automatic over-budget flags, the year-end outlook two ways (rest of budget as planned, or continue at the actual run-rate), and capex budget vs spent. Explain the biggest variances and what to do; do not recompute.",
  inputSchema: z.object({ period: z.string().default("YTD"), budgetId: z.string().optional() }),
  run: read((i: any) => budgetVsActual(i.period, i.budgetId)),
});
export const planningTools = [opexForecastTool, planForecastTool, addCapexTool, updateCapexTool, removeCapexTool, capexScheduleTool, listCapexTool, saveBudgetTool, listBudgetsTool, budgetVsActualTool];
