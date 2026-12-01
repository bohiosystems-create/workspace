import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { INTEL_KINDS, getIntel, listIntel, saveIntel } from "../core/intel.js";

export const saveMarketItem = betaZodTool({
  name: "save_market_item",
  description: "Record ONE verified market finding from your web research: a new/expanded airport, jet-fuel market news, news about an operator, a newly launched operator or regulation change. Only save what a source page actually says; the summary must be factual, 1-3 sentences, no speculation. Duplicates (same URL) are ignored.",
  inputSchema: z.object({
    kind: z.enum(INTEL_KINDS), title: z.string().max(200), summary: z.string().max(600), url: z.string().url().describe("The page that says it"),
    region: z.string().describe("Country or region, e.g. Kazakhstan, East Africa"), entities: z.array(z.string()).max(8).default([]).describe("Operators/airports/companies named"), sourceDate: z.string().optional().describe("Publication date YYYY-MM-DD if shown"),
  }),
  run: async (i) => { const r = saveIntel(i); return r.duplicate ? `Already recorded as ${r.id}.` : `Saved ${r.id}.`; },
});

export const listMarketIntel = betaZodTool({
  name: "list_market_intel",
  description: "Read recent market findings saved by the daily scan (newest first). Use these ids to anchor outreach; never cite anything that is not in this list.",
  inputSchema: z.object({ days: z.number().int().min(1).max(120).default(14), kind: z.enum(INTEL_KINDS).optional() }),
  run: async ({ days, kind }) => JSON.stringify(listIntel(days, kind)),
});
export { getIntel };
