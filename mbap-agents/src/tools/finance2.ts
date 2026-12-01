import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx, isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import { ALL_CATS, addExpense, allExpenses, analyzeCosts, baseFromActuals, cutImpact, sensitivity, removeExpense } from "../core/ledger.js";
import { buildPnl, exportPath, readExport } from "../core/pnlExcel.js";
import { looksLikePnl } from "../core/pnlGuard.js";
import { sendMail } from "../core/mail.js";
import { mailboxOf } from "../core/mailboxes.js";
import { getSettings } from "../core/settings.js";

const period = z.string().default("last-month").describe("2026-11, 2026-Q4, YTD, YTD-2026, last-month, last-quarter or last-12-months");
const read = <T>(fn: (i: T) => unknown) => async (i: T) => { if (isExternal()) return NOT_FOR_CUSTOMERS; try { return JSON.stringify(fn(i)); } catch (e) { return `Error: ${String((e as Error).message ?? e)}`; } };
const owner = () => ctx()?.session.actor.kind === "internal";

export const generatePnlTool = betaZodTool({
  name: "generate_pnl",
  description: "Issue a profit and loss statement. P&Ls are issued ONLY as an Excel workbook (sheets: P&L, Monthly, Invoices, Ledger, Assumptions, Notes; live formulas tied to the invoices and ledger; compared with the prior equal period). Returns the file name, headline figures and data-quality notes. Tell the owner the exact file name. NEVER write P&L lines (a table or list of revenue, COGS, gross profit, operating costs, EBITDA) in chat, WhatsApp, an email body or a report: such text is removed automatically. At most mention one headline figure in a sentence. To email the file use send_pnl_excel.",
  inputSchema: z.object({ period, compare: z.boolean().default(true) }),
  run: async (i: any) => {
    if (isExternal()) return NOT_FOR_CUSTOMERS;
    try { const f = await buildPnl(i.period, { compare: i.compare }); return JSON.stringify({ file: f.file, period: f.period, headline: f.headline, notes: f.notes, format: "Excel workbook (.xlsx). Give the owner this exact file name; the panel and WhatsApp deliver the file itself." }); }
    catch (e) { return `Error: ${String((e as Error).message ?? e)}`; }
  },
});
/** Who may receive a P&L by email: the owner, and addresses the owner has put in PNL_RECIPIENTS. */
const allowedTo = (to: string) => { const t = to.trim().toLowerCase(); return t === (getSettings().ownerEmail || "").toLowerCase() || (process.env.PNL_RECIPIENTS ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean).includes(t); };
export const sendPnlExcelTool = betaZodTool({
  name: "send_pnl_excel",
  description: "Email a P&L as an Excel attachment. Give the file name from generate_pnl, or a period to generate it now. Goes to the owner by default; other recipients only if the owner has allowlisted their address (PNL_RECIPIENTS). Only when the owner asked you to send it. The email body contains no figures.",
  inputSchema: z.object({ file: z.string().optional(), period: z.string().optional(), to: z.string().email().optional(), note: z.string().max(300).optional() }),
  run: async (i: any) => {
    if (ctx()?.session.actor.kind !== "internal") return "REFUSED: only the owner can have a P&L emailed.";
    const to = i.to ?? getSettings().ownerEmail; if (!to) return "REFUSED: no recipient: set the owner's email in the panel.";
    if (!allowedTo(to)) return `REFUSED: ${to} is not the owner or an allowlisted recipient (PNL_RECIPIENTS). P&Ls are confidential.`;
    if (i.note && looksLikePnl(i.note)) return "REFUSED: the note contains P&L lines. P&Ls go only inside the Excel file.";
    try {
      let file = i.file as string | undefined; if (file && !exportPath(file)) return "REFUSED: unknown file. Generate it first with generate_pnl.";
      if (!file) { if (!i.period) return "REFUSED: give a file name or a period."; file = (await buildPnl(i.period)).file; }
      const bytes = readExport(file)!;
      await sendMail({ to, subject: `MBAP P&L: ${file.replace(/^pnl-|-[0-9a-f]{6}\.xlsx$/g, "")}`, body: `Attached: the profit and loss statement as an Excel workbook.${i.note ? "\n\n" + i.note : ""}\n\nManagement accounts, unaudited.`, kind: "report", ref: file, from: mailboxOf("cfo"), bcc: to.toLowerCase() !== (getSettings().ownerEmail || "").toLowerCase() && getSettings().ownerEmail ? [getSettings().ownerEmail] : undefined, attachments: [{ name: file, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", bytes }] });
      return `Sent ${file} to ${to} as an attachment.`;
    } catch (e) { return `Error: ${String((e as Error).message ?? e)}`; }
  },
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
export const financeTools = [generatePnlTool, sendPnlExcelTool, runSensitivityTool, analyzeCostsTool, costCutImpactTool, recordExpenseTool, listExpensesTool, removeExpenseTool];

