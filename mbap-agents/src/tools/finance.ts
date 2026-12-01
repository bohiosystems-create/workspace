import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { finance, invoices, campaigns } from "../data/store.js";
import { daysBetween } from "../core/dunning.js";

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
  run: async ({ minDaysOverdue }) => {
    const now = new Date();
    const rows = [...invoices.values()].filter((v) => v.status === "issued" || v.status === "disputed").map((v) => ({ invoice: v.id, customer: v.customer, amount: v.amount, currency: v.currency, daysOverdue: Math.max(0, v.due ? daysBetween(v.due, now) : 0), status: v.status }));
    return JSON.stringify(rows.filter((r) => r.daysOverdue >= minDaysOverdue));
  },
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

import { PRICING as P, type ContractYear } from "../knowledge/pricing.js";
import { isExternal } from "../core/context.js";

/** Pure function so it can be unit-tested and reused by any agent. */
export function priceCheck(pricePerLitre: number, litres: number, year: ContractYear) {
  const target = P.schedule[year].sellAvg;
  const margin = +(pricePerLitre - P.buyCost).toFixed(4);
  const status =
    pricePerLitre <= P.buyCost ? "REJECT_AT_OR_BELOW_COST" :
    pricePerLitre > P.listPrice ? "ABOVE_LIST" :
    pricePerLitre < target - 1e-9 ? "NEEDS_APPROVAL_BELOW_YEAR_AVERAGE" : "WITHIN_AUTHORITY";
  return {
    status, contractYear: year, pricePerLitre, buyCost: P.buyCost, listPrice: P.listPrice, yearAverageSell: target,
    marginPerLitre: margin, discountFromList: +(P.listPrice - pricePerLitre).toFixed(4),
    totalMargin: +(margin * litres).toFixed(2), totalRevenue: +(pricePerLitre * litres).toFixed(2),
    minimumAuthorisedPrice: target,
  };
}

export const priceCheckTool = betaZodTool({
  name: "price_check",
  description: "Check a proposed jet fuel sell price (USD/L) against MBAP's buy cost, list price and the contract-year average. Returns margin and whether it is within authority, needs approval, or must be rejected. Use for EVERY quote.",
  inputSchema: z.object({ pricePerLitre: z.number(), litres: z.number().positive(), contractYear: z.enum(["Y1", "Y2", "Y3"]) }),
  run: async (i) => {
    const r = priceCheck(i.pricePerLitre, i.litres, i.contractYear);
    // Customers must never see MBAP's cost, margin or negotiation floor: they only learn the verdict.
    return JSON.stringify(isExternal() ? { status: r.status, pricePerLitre: r.pricePerLitre, listPrice: r.listPrice } : r);
  },
});
