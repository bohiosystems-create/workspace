import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { leads, nextId } from "../data/store.js";
import { isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";

export const findLead = betaZodTool({
  name: "crm_find_lead",
  description: "Search the CRM for a lead/account by company name or lead id.",
  inputSchema: z.object({ query: z.string() }),
  run: async ({ query }) => {
    if (isExternal()) return NOT_FOR_CUSTOMERS; // CRM contents never go to people we are chatting with
    const q = query.toLowerCase();
    const hits = [...leads.values()].filter((l) => l.id.toLowerCase() === q || l.company.toLowerCase().includes(q));
    return JSON.stringify(hits.length ? hits : { found: false });
  },
});

export const upsertLead = betaZodTool({
  name: "crm_upsert_lead",
  description: "Create a lead or update fields/notes on an existing one. Always log what the prospect said.",
  inputSchema: z.object({
    id: z.string().optional().describe("Existing lead id; omit to create"),
    company: z.string(), contact: z.string(),
    segment: z.string().describe("fleet, industrial, commercial, retail-station, government, other"),
    volumeLitresMonth: z.number().optional(),
    stage: z.enum(["new", "contacted", "qualified", "proposal", "negotiation", "won", "lost"]),
    note: z.string().optional(),
  }),
  run: async (i) => {
    const id = (isExternal() ? undefined : i.id) ?? nextId("L", leads.size + 1000); // outsiders can only create, never overwrite
    const prev = leads.get(id);
    leads.set(id, { id, company: i.company, contact: i.contact, segment: i.segment, volumeLitresMonth: i.volumeLitresMonth, stage: i.stage, notes: [...(prev?.notes ?? []), ...(i.note ? [i.note] : [])] });
    return `Saved lead ${id}`;
  },
});

export const scoreLead = betaZodTool({
  name: "score_lead",
  description: "Deterministic qualification score (0-100) from budget/authority/need/timeline signals. Use it so scoring is consistent across reps.",
  inputSchema: z.object({
    monthlyLitres: z.number(), decisionMaker: z.boolean(), hasCurrentSupplier: z.boolean(),
    needWithinDays: z.number().describe("Days until they need supply"), creditApprovedOrCash: z.boolean(),
  }),
  run: async (i) => {
    const s = Math.min(40, i.monthlyLitres / 5000) + (i.decisionMaker ? 20 : 5) + (i.needWithinDays <= 30 ? 25 : i.needWithinDays <= 90 ? 12 : 3) + (i.creditApprovedOrCash ? 15 : 5);
    const score = Math.round(Math.min(100, s));
    return JSON.stringify({ score, tier: score >= 70 ? "hot: assign AE now" : score >= 40 ? "warm: nurture + AE call" : "cold: SDR nurture" });
  },
});

export const bookMeeting = betaZodTool({
  name: "book_meeting",
  description: "Book a discovery/closing meeting between a prospect and an MBAP AE.",
  inputSchema: z.object({ leadId: z.string(), proposedTime: z.string().describe("ISO datetime or natural window"), attendeeEmail: z.string().optional() }),
  run: async (i) => `Meeting request recorded for ${i.leadId} at ${i.proposedTime} (calendar integration not connected yet: AE will confirm).`,
});
