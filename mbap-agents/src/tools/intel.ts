import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import { IMPACTS, INTEL_KINDS, URGENCIES, getIntel, listIntel, saveIntel } from "../core/intel.js";

export const saveMarketItem = betaZodTool({
  name: "save_market_item",
  description: "Record ONE verified market finding from your web research: a new/expanded airport, jet-fuel market news, news about an operator, a newly launched operator or regulation change. Only save what a source page actually says; the summary must be factual, 1-3 sentences, no speculation. Duplicates (same URL) are ignored.",
  inputSchema: z.object({
    kind: z.enum(INTEL_KINDS), title: z.string().max(200), summary: z.string().max(600), url: z.string().url().describe("The page that says it"),
    region: z.string().describe("Country or region, e.g. Kazakhstan, East Africa"), entities: z.array(z.string()).max(8).default([]).describe("Operators/airports/companies named"), sourceDate: z.string().optional().describe("Publication date YYYY-MM-DD if shown"),
  }),
  run: async (i) => { if (isExternal()) return NOT_FOR_CUSTOMERS; const r = saveIntel(i); return r.duplicate ? `Already recorded as ${r.id}.` : `Saved ${r.id}.`; },
});

export const listMarketIntel = betaZodTool({
  name: "list_market_intel",
  description: "Read recent market findings saved by the daily scan (newest first). Use these ids to anchor outreach; never cite anything that is not in this list.",
  inputSchema: z.object({ days: z.number().int().min(1).max(120).default(14), kind: z.enum(INTEL_KINDS).optional() }),
  run: async ({ days, kind }) => (isExternal() ? NOT_FOR_CUSTOMERS : JSON.stringify(listIntel(days, kind))),
});
export const saveRegulatoryWave = betaZodTool({
  name: "save_regulatory_wave",
  description: "Record ONE real regulatory change in oil & gas / aviation fuel anywhere in the world, with your assessment of what it means for MBAP (a Dubai jet-fuel marketer selling to charter, cargo, NGO and mining operators, focus Africa and Central Asia). Only record what an official source or two independent credible sources state; rumours and drafts are confidence 'low'. immediate = already in force or within 14 days. opportunityForMbap must be concrete (who loses a supplier, who must switch, which market opens). Not legal advice. Duplicates (same URL) are ignored.",
  inputSchema: z.object({
    title: z.string().max(200), summary: z.string().max(600).describe("What changed, factually, 1-3 sentences"), url: z.string().url(),
    jurisdiction: z.string().describe("Country, bloc or 'global'"), effectiveDate: z.string().optional().describe("YYYY-MM-DD when it takes or took effect"), sourceDate: z.string().optional(),
    impact: z.enum(IMPACTS).describe("For MBAP"), urgency: z.enum(URGENCIES), affected: z.array(z.string()).max(8).describe("Operators, segments, countries or airports affected"),
    opportunityForMbap: z.string().max(400), confidence: z.enum(["high", "medium", "low"]),
  }),
  run: async (i) => {
    if (isExternal()) return NOT_FOR_CUSTOMERS; // outsiders must never be able to plant waves (they trigger alerts and anchor outreach)
    const r = saveIntel({ kind: "regulation", title: i.title, summary: i.summary, url: i.url, region: i.jurisdiction, entities: i.affected, sourceDate: i.sourceDate,
      reg: { jurisdiction: i.jurisdiction, effectiveDate: i.effectiveDate, impact: i.impact, urgency: i.urgency, affected: i.affected, opportunityForMbap: i.opportunityForMbap, confidence: i.confidence } });
    return r.duplicate ? `Already recorded as ${r.id}.` : `Saved ${r.id}.`;
  },
});
export { getIntel };
