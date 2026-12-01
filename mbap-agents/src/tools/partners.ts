import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { partners, tickets, nextId } from "../data/store.js";
import { isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";

export const getPartner = betaZodTool({
  name: "get_partner_account",
  description: "Fetch a partner (station operator, transporter, supplier, distributor) by id or name, with open tickets, volumes and contract end date.",
  inputSchema: z.object({ query: z.string() }),
  run: async ({ query }) => {
    if (isExternal()) return NOT_FOR_CUSTOMERS;
    const q = query.toLowerCase();
    return JSON.stringify([...partners.values()].filter((p) => p.id.toLowerCase() === q || p.name.toLowerCase().includes(q)));
  },
});

export const openPartnerTicket = betaZodTool({
  name: "open_partner_ticket",
  description: "Open a ticket for the relevant internal team on a partner's behalf.",
  inputSchema: z.object({
    partnerId: z.string(),
    kind: z.enum(["supply", "payment", "equipment", "contract", "compliance", "other"]),
    summary: z.string(),
  }),
  run: async (i) => {
    if (isExternal()) return NOT_FOR_CUSTOMERS;
    const id = nextId("T", tickets.length);
    tickets.push({ id, kind: i.kind, ref: i.partnerId, summary: i.summary });
    return `Ticket ${id} opened.`;
  },
});

export const renewalRisk = betaZodTool({
  name: "partner_renewal_risk",
  description: "Flag partners whose contract ends within N days so account managers can act early.",
  inputSchema: z.object({ withinDays: z.number().default(180) }),
  run: async ({ withinDays }) => {
    if (isExternal()) return NOT_FOR_CUSTOMERS;
    const limit = Date.now() + withinDays * 864e5;
    return JSON.stringify([...partners.values()].filter((p) => Date.parse(p.contractEnd) <= limit));
  },
});
