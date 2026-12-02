import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx, isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import * as P from "../core/procurement.js";

/** Procurement data is internal: it reveals what MBAP pays and who supplies it. Customers never reach any of this. */
const actor = () => ctx()?.session.actor.kind ?? "external";
const staff = <T>(fn: (i: T) => unknown | Promise<unknown>) => async (i: T) => (isExternal() ? NOT_FOR_CUSTOMERS : JSON.stringify(await fn(i)));
const ITEM = z.enum(P.ITEMS).describe("fuel = delivered jet fuel from the partner/supplier; depot = airport depot and into-plane service; logistics = transport; other");
const publicSupplier = (x: P.Supplier) => ({ id: x.id, name: x.name, category: x.category, country: x.country, airports: x.airports, contact: x.contactName, email: x.email, status: x.status, source: x.sourceUrl, notes: x.notes, lastContacted: x.lastContacted });

export const listSuppliersTool = betaZodTool({
  name: "list_suppliers", description: "Suppliers on file with their status: incumbent (has a contract), approved (the owner cleared us to contact it), prospect (found, NOT cleared: never contactable), blocked.",
  inputSchema: z.object({ status: z.enum(["incumbent", "approved", "prospect", "blocked"]).optional() }),
  run: staff((i: any) => P.listSuppliers(i.status).map(publicSupplier)),
});
export const saveSupplierTool = betaZodTool({
  name: "save_supplier",
  description: "Add a potential supplier you found (always saved as a PROSPECT: you cannot contact it until the owner clears it) or add detail to one on file. Use official sources: the company's own site, a regulator's licence list, an airport authority's concession list. Never save an address you cannot trace to an official page. Contact details of a cleared supplier can only be changed by the owner.",
  inputSchema: z.object({ name: z.string().min(2), category: z.enum(P.CATEGORIES), country: z.string(), airports: z.array(z.string()).optional().describe("ICAO codes the supplier serves"), contactName: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), sourceUrl: z.string().url().optional(), notes: z.string().max(400).optional() }),
  run: staff((i: any) => P.saveSupplier(i, actor())),
});
export const setSupplierStatusTool = betaZodTool({
  name: "set_supplier_status", description: "OWNER ONLY. Clear a supplier for contact (approved), mark it incumbent, or block it. Use only when the owner tells you to, in this conversation.",
  inputSchema: z.object({ supplierId: z.string(), status: z.enum(["incumbent", "approved", "prospect", "blocked"]) }),
  run: async (i) => (isExternal() ? NOT_FOR_CUSTOMERS : P.setSupplierStatus(i.supplierId, i.status, actor())),
});
export const listContractsTool = betaZodTool({
  name: "list_contracts", description: "Active supply contracts: what MBAP pays now, per item and airport, with end dates. Where none is recorded, current_price shows the company pricing model.",
  inputSchema: z.object({}), run: staff(() => ({ contracts: P.listContracts(), currentPrice: { fuel: P.currentPrice("fuel"), depot: P.currentPrice("depot"), logistics: P.currentPrice("logistics") } })),
});
export const addContractTool = betaZodTool({
  name: "add_contract", description: "OWNER ONLY. Record an existing supply contract the owner tells you about (supplier, item, USD per litre, start and end). It replaces the active contract for the same supplier, item and airport.",
  inputSchema: z.object({ supplierId: z.string(), item: ITEM, airport: z.string().optional(), usdPerLitre: z.number().positive(), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), notes: z.string().optional() }),
  run: async (i) => (isExternal() ? NOT_FOR_CUSTOMERS : P.addContract(i, actor())),
});
export const recordQuoteTool = betaZodTool({
  name: "record_quote",
  description: "Record ONE quote exactly as the supplier gave it (a reply you read, or a price a supplier publishes on its own page with the URL). Give the figure and unit as stated; the code converts to USD per litre, checks it is plausible, supersedes the supplier's earlier quote and flags an incumbent's price rise to the owner. Never record a number you inferred or a quote that is not clearly stated.",
  inputSchema: z.object({ supplierId: z.string(), item: ITEM, airport: z.string().optional(), value: z.number().positive(), unit: z.enum(["USD/L", "USD/gal", "USD/bbl", "USD/MT"]), currency: z.string().length(3).default("USD"), receivedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), validUntil: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), terms: z.string().max(300).optional().describe("Payment terms, Incoterm, minimum volume, what is included"), source: z.enum(["email", "web", "call", "tender"]), sourceUrl: z.string().url().optional() }),
  run: async (i) => { if (isExternal()) return NOT_FOR_CUSTOMERS; const r = await P.recordQuote(i as P.QuoteInput, actor()); return r.ok ? JSON.stringify(r) : `REJECTED: ${r.error}`; },
});
export const listQuotesTool = betaZodTool({
  name: "list_quotes", description: "Quotes on file (live ones by default), normalised to USD per litre.",
  inputSchema: z.object({ supplierId: z.string().optional(), item: ITEM.optional(), live: z.boolean().default(true) }),
  run: staff((i: any) => P.listQuotes({ supplierId: i.supplierId, item: i.item }).filter((q) => !i.live || P.quoteIsLive(q))),
});
export const priceGapsTool = betaZodTool({
  name: "price_gaps", description: "THE comparison: for each item and airport, what MBAP pays now, the best live quote, the gap per litre and the saving per year (sized on the last 90 days of invoiced litres). Always use this for any statement about savings: never calculate them yourself.",
  inputSchema: z.object({}), run: staff(() => P.priceGaps()),
});
export const openNegotiationTool = betaZodTool({
  name: "open_negotiation", description: "Open (or find) the negotiation for a supplier and item, with MBAP's target price in USD/L. The target is CONFIDENTIAL: it is kept in code and any message that contains it is refused.",
  inputSchema: z.object({ supplierId: z.string(), item: ITEM, airport: z.string().optional(), targetUsdPerLitre: z.number().positive().optional() }),
  run: async (i) => { if (isExternal()) return NOT_FOR_CUSTOMERS; return JSON.stringify(P.openNegotiation(i)); },
});
export const listNegotiationsTool = betaZodTool({
  name: "list_negotiations", description: "Negotiations with their rounds and status (confidential targets included: for your use only).", inputSchema: z.object({ openOnly: z.boolean().default(true) }),
  run: staff((i: any) => P.listNegotiations(i.openOnly)),
});
export const logRoundTool = betaZodTool({
  name: "log_negotiation_round", description: "Log what a supplier just replied (direction in) with their price if they gave one. Outgoing rounds are logged automatically when a message is sent.",
  inputSchema: z.object({ negotiationId: z.string(), summary: z.string().max(500), usdPerLitre: z.number().positive().optional() }),
  run: async (i) => (isExternal() ? NOT_FOR_CUSTOMERS : P.logRound(i.negotiationId, { direction: "in", summary: i.summary, usdPerLitre: i.usdPerLitre })),
});
export const updateNegotiationTool = betaZodTool({
  name: "update_negotiation", description: "Park or stop a negotiation: open, awaiting_supplier, awaiting_human, stalled, closed_no_deal. You cannot mark one agreed: only the owner's approval of an award does that.",
  inputSchema: z.object({ negotiationId: z.string(), status: z.enum(["open", "awaiting_supplier", "awaiting_human", "stalled", "closed_no_deal"]) }),
  run: async (i) => (isExternal() ? NOT_FOR_CUSTOMERS : P.setNegotiationStatus(i.negotiationId, i.status)),
});
export const sendSupplierMessageTool = betaZodTool({
  name: "send_supplier_message",
  description: "Write to ONE supplier the owner has cleared (status approved or incumbent): a request for quote (rfq), a challenge of their current price (challenge), a counter or a request for their best and final offer (counter), a chase (followup), a clarification, or, only after the owner approved an award, the acceptance. The recipient is the supplier's address on file: you cannot supply one. Whether it is sent or waits for the owner is set in the Procurement tab. Code refuses: prospects and blocked suppliers, commitment wording (accept, agree, confirm, order, award) except in an approved acceptance, MBAP's costs, margins and target price, the names of other suppliers, and anything over the cadence and daily caps. Be specific (volume, airports, product spec, delivery terms, period), courteous and firm; ask for their best price; never bluff.",
  inputSchema: z.object({ supplierId: z.string(), kind: z.enum(["rfq", "challenge", "counter", "followup", "clarification", "acceptance"]), subject: z.string(), body: z.string().describe("Plain text, no signature"), item: ITEM.optional(), negotiationId: z.string().optional(), quoteId: z.string().optional().describe("Required for acceptance: the quote the owner approved") }),
  run: async (i) => (isExternal() ? NOT_FOR_CUSTOMERS : P.submitSupplierMessage(i as any, actor())),
});
export const recommendAwardTool = betaZodTool({
  name: "recommend_award",
  description: "Recommend switching to, or renewing at, a live quote. This NEVER commits MBAP: it creates a decision for the owner with the saving computed by code. Only the owner's approval records the new price; you may then send the acceptance. The supplier must already be cleared.",
  inputSchema: z.object({ quoteId: z.string(), rationale: z.string().describe("Why this quote: price, reliability, terms, risks, what you checked"), contractEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
  run: async (i) => { if (isExternal()) return NOT_FOR_CUSTOMERS; const r = await P.recommendAward(i); return typeof r === "string" ? r : `Decision ${r.id} ${r.isNew ? "created" : "already open"} for the owner. Nothing has been committed.`; },
});
export const involveHumanTool = betaZodTool({
  name: "involve_human",
  description: "Put a decision or request in front of the owner (urgent and high priority also email them at once). Use for: a new supplier that needs clearance (kind new_supplier, with its supplierId: sanctions, KYC and reputation are the owner's call), a contract ending, an incumbent's price rise, a quote in a currency you cannot convert, a supplier who wants a call or a visit, a deal that needs a signature, or any doubt. State the decision needed and your recommendation.",
  inputSchema: z.object({ kind: z.enum(["new_supplier", "decision", "help", "contract_expiry", "price_increase"]), title: z.string().max(140), details: z.string().describe("Everything the owner needs to decide in one read: facts, numbers, your recommendation"), urgency: z.enum(["normal", "high", "urgent"]).default("normal"), supplierId: z.string().optional() }),
  run: async (i) => { if (isExternal()) return NOT_FOR_CUSTOMERS; const r = await P.addTask({ kind: i.kind, title: i.title, details: i.details, urgency: i.urgency, supplierId: i.supplierId }); return `Decision ${r.id} ${r.isNew ? "created" : "was already open"} for the owner.`; },
});
export const listTasksTool = betaZodTool({
  name: "list_decisions", description: "Decisions waiting for the owner, or recently decided (approved awards you may now accept).", inputSchema: z.object({ status: z.enum(["open", "approved", "rejected"]).optional() }),
  run: staff((i: any) => P.listTasks(i.status)),
});
export const decideTool = betaZodTool({
  name: "record_decision",
  description: "OWNER ONLY. Record the owner's decision on a waiting item when they tell you in this conversation (approve or reject). Approving an award records the new contract price; approving a new supplier clears it for contact. Never decide for the owner.",
  inputSchema: z.object({ decisionId: z.string(), approve: z.boolean(), note: z.string().optional() }),
  run: async (i) => (isExternal() ? NOT_FOR_CUSTOMERS : P.resolveTask(i.decisionId, i.approve, i.note, actor())),
});
export const procurementTools = [listSuppliersTool, saveSupplierTool, setSupplierStatusTool, listContractsTool, addContractTool, recordQuoteTool, listQuotesTool, priceGapsTool, openNegotiationTool, listNegotiationsTool, logRoundTool, updateNegotiationTool, sendSupplierMessageTool, recommendAwardTool, involveHumanTool, listTasksTool, decideTool];
