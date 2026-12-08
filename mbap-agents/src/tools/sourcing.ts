import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx } from "../core/context.js";
import { cases, logReply, sendEnquiry, decideOutreach, approveMore, keepOrClose } from "../core/sourcing.js";

const kind = () => ctx()?.session.actor.kind ?? "external";
const notExternal = () => (kind() === "external" ? "REFUSED: not for customers." : null);
export const sourcingCasesTool = betaZodTool({ name: "sourcing_cases", description: "Open sourcing cases (airports with no supplier): who was asked, who answered.", inputSchema: z.object({}), run: async () => notExternal() ?? JSON.stringify(cases(true).map((c) => ({ id: c.id, airport: c.airport, quote: c.quoteId, upliftDate: c.upliftDate, asked: c.outreaches.map((o) => ({ id: o.id, name: o.name, email: o.email, replied: !!o.reply })), extraApproved: c.extraApproved }))) });
export const sendEnquiryTool = betaZodTool({
  name: "send_supply_enquiry", description: "Send the fixed Jet A-1 supply enquiry for a sourcing case to one supplier you found. Code writes the message (uplift date, price, payment and supply terms; the client is never named) and enforces the limit of 5 per case; more needs the owner.",
  inputSchema: z.object({ caseId: z.string(), supplierName: z.string(), email: z.string(), sourceUrl: z.string().optional() }), run: async (i: any) => notExternal() ?? (await sendEnquiry(i.caseId, { name: i.supplierName, email: i.email, sourceUrl: i.sourceUrl })),
});
export const logReplyTool = betaZodTool({
  name: "log_enquiry_reply", description: "A supplier answered a sourcing enquiry (read it with read_inbox / read_email). Record the FULL reply text unchanged, your short summary and the figures exactly as stated (price converted to USD per litre). The owner gets all of it and decides; you cannot approve anything.",
  inputSchema: z.object({ caseId: z.string(), email: z.string(), fullReply: z.string(), summary: z.string(), priceUsdPerL: z.number().optional(), basis: z.enum(["all_in", "fuel"]).optional(), validUntil: z.string().optional().describe("YYYY-MM-DD as the supplier stated"), paymentTerms: z.string().optional(), supplyTerms: z.string().optional() }),
  run: async (i: any) => notExternal() ?? (await logReply(i.caseId, { email: i.email }, i)),
});
export const decideOutreachTool = betaZodTool({ name: "decide_supplier_offer", description: "OWNER ONLY. Approve or reject a supplier's offer in a sourcing case (S-0001.2), or approve more outreach (more: true with the case id).", inputSchema: z.object({ id: z.string(), approve: z.boolean(), more: z.boolean().optional() }), run: async (i: any) => (kind() !== "internal" ? "REFUSED: only the owner can approve a supplier." : i.more ? await approveMore(i.id) : await decideOutreach(i.id, i.approve)) });
export const keepOrCloseSourcingTool = betaZodTool({ name: "keep_or_close_sourcing", description: "OWNER ONLY. A sourcing case (S-0001) with no supplier offer: keep looking for another 24 hours (keep: true), or close it now and tell the client we cannot help (keep: false).", inputSchema: z.object({ caseId: z.string(), keep: z.boolean() }), run: async (i: any) => (kind() !== "internal" ? "REFUSED: only the owner can do this." : await keepOrClose(i.caseId, i.keep)) });
export const sourcingTools = [keepOrCloseSourcingTool, sourcingCasesTool, sendEnquiryTool, logReplyTool, decideOutreachTool];
