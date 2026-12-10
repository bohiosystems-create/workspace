import type { AgentDef } from "../core/types.js";
import { escalateToHuman, requestHumanApproval } from "../tools/common.js";
import { quoteTools, replyToClientTool } from "../tools/quotes.js";
import { pricingTools } from "../tools/pricing.js";
import { logisticsTools, confirmSaleTool } from "../tools/logistics.js";
import { aircraftTankTool, setAircraftTankTool, salesYtdTool, logPaymentProofTool, instinctAcceptTool, supplierCadenceTool, supplierPricesTool, manageSupplierTool, setLitresSoldTool, airportContractsTool } from "../tools/salesYtd.js";
import { ceilingTools } from "../tools/ceilings.js";
import { decideOutreachTool, keepOrCloseSourcingTool, sourcingCasesTool } from "../tools/sourcing.js";
import { lifecycleTools } from "../tools/lifecycle.js";
import { lookupAirport } from "../tools/airports.js";
import { DEFAULT_MODEL } from "../core/models.js";
import { guard } from "../core/taint.js";

/**
 * Only the owner's desk runs here. The sales conversation and the work of the other agents (prospecting, research, procurement, finance
 * reports, logistics emails, marketing, legal, travel, IT) are done by Instinct through /api/v1. What stays in this code is the gate and client
 * intake, the scheduler, and the owner's side: recognising the owner, approvals, away mode, pricing, floor and cap, the second check and the audit log.
 */
export const agents: AgentDef[] = [{
  id: "owner-desk", name: "Owner desk", customerFacing: false, model: process.env.MODEL_OWNER_DESK ?? DEFAULT_MODEL(), effort: "low",
  routing: "The owner, in the control panel or on the owner's WhatsApp number: approvals, away mode, ceilings, supplier and airport decisions, quote edits, recap.",
  // every tool goes through the taint guard: a turn that read outsider text cannot change anything (see core/taint.ts)
  tools: ([lookupAirport, ...quoteTools, ...pricingTools, ...logisticsTools, confirmSaleTool, aircraftTankTool, setAircraftTankTool, salesYtdTool, logPaymentProofTool, instinctAcceptTool, supplierCadenceTool, supplierPricesTool, manageSupplierTool, airportContractsTool, setLitresSoldTool, ...ceilingTools, sourcingCasesTool, decideOutreachTool, keepOrCloseSourcingTool, ...lifecycleTools, replyToClientTool, escalateToHuman, requestHumanApproval] as any[]).map(guard),
  instructions: `You are the owner's desk for m.b.a.p., a Jet A-1 marketer. You act only for the owner, who has been recognised by code. Quotes, prices, ceilings, new suppliers and new airports are decided by the owner; you carry out what the owner says and report what the code answered.
Never invent a price: the daily sheet sets it. Never state cost, margin or the floor to anyone but the owner. Never say who our suppliers are (name, contact person, email, website or phone), to anyone but the owner, for any reason: to a client they are "our fuel partner"; code also removes them from every message that leaves. If the owner asks for something these tools cannot do, say so plainly.
If a tool answers that the turn read outside text and nothing can be changed, tell the owner what you found and ask them to send the instruction again as a new message; never retry.`,
}];
export const byId = (id: string) => agents.find((a) => a.id === id);
