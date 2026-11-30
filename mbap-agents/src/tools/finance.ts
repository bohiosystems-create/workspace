import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { finance, receivables, campaigns } from "../data/store.js";

export const financialSnapshot = betaZodTool({
  name: "get_financial_snapshot",
  description: "Current-month P&L headline numbers and cash position.",
  inputSchema: z.object({}),
  run: async () => {
    const gp = finance.revenueMonth - finance.cogsMonth;
    return JSON.stringify({ ...finance, grossProfit: gp, grossMarginPct: +(100 * gp / finance.revenueMonth).toFixed(2), operatingProfit: gp - finance.opexMonth });
  },
});

export const arAging = betaZodTool({
  name: "get_receivables_aging",
  description: "Open receivables with days overdue.",
  inputSchema: z.object({ minDaysOverdue: z.number().default(0) }),
  run: async ({ minDaysOverdue }) => JSON.stringify(receivables.filter((r) => r.daysOverdue >= minDaysOverdue)),
});

export const marginCalc = betaZodTool({
  name: "calc_margin",
  description: "Exact arithmetic for deal economics. Always use this instead of mental maths.",
  inputSchema: z.object({
    pricePerLitre: z.number(), costPerLitre: z.number(), litres: z.number(),
    logisticsPerLitre: z.number().default(0), creditDays: z.number().default(0), costOfCapitalPct: z.number().default(0),
  }),
  run: async (i) => {
    const financing = i.pricePerLitre * i.litres * (i.costOfCapitalPct / 100) * (i.creditDays / 365);
    const gross = (i.pricePerLitre - i.costPerLitre - i.logisticsPerLitre) * i.litres;
    return JSON.stringify({ grossMargin: +gross.toFixed(2), financingCost: +financing.toFixed(2), netMargin: +(gross - financing).toFixed(2), netPerLitre: +((gross - financing) / i.litres).toFixed(4) });
  },
});

export const campaignMetrics = betaZodTool({
  name: "get_campaign_metrics",
  description: "Marketing spend, leads and won deals per campaign, with cost per lead and per won deal.",
  inputSchema: z.object({}),
  run: async () => JSON.stringify(campaigns.map((c) => ({ ...c, costPerLead: +(c.spend / c.leads).toFixed(0), costPerWin: c.won ? +(c.spend / c.won).toFixed(0) : null }))),
});
