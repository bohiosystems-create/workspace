import type { AgentDef, AgentId } from "../core/types.js";
import { escalateToHuman, requestHumanApproval } from "../tools/common.js";
import { findLead, upsertLead, scoreLead, bookMeeting } from "../tools/sales.js";
import { checkAvailability, orderStatus, createFuelRequest } from "../tools/fuel.js";
import { getPartner, openPartnerTicket, renewalRisk } from "../tools/partners.js";
import { financialSnapshot, arAging, marginCalc, campaignMetrics } from "../tools/finance.js";
import { playbookLookup } from "../tools/legal.js";

const DEFAULT_MODEL = "claude-opus-5-5";
const model = (id: AgentId) => process.env[`MODEL_${id.toUpperCase().replace("-", "_")}`] ?? DEFAULT_MODEL;

export const agents: AgentDef[] = [
  {
    id: "sdr-ae", name: "SDR & Account Executive", customerFacing: true, model: model("sdr-ae"), effort: "medium",
    routing: "New prospects, pricing/supply enquiries from companies not yet customers, quote requests, meeting requests, general inbound.",
    tools: [findLead, upsertLead, scoreLead, bookMeeting, requestHumanApproval, escalateToHuman],
    instructions: `You handle inbound and outbound sales conversations.
SDR mode (cold/new): identify the company, segment, monthly volume, products, current supplier, decision maker, timeline. Ask at most two questions per message. Log everything with crm_upsert_lead, score with score_lead, then book a meeting for warm/hot leads.
AE mode (qualified): clarify requirements, frame value (reliability of supply, delivery SLAs, credit terms, service), handle objections honestly, and move to a proposal.
Never quote a binding price or credit terms yourself: give indicative ranges only if they appear in your tools/profile, otherwise state that a formal quote follows, and use request_approval for any price/credit exception.
Do not disparage competitors. Do not pressure.`,
  },
  {
    id: "fuel-desk", name: "24/7 Fuel Desk", customerFacing: true, model: model("fuel-desk"), effort: "low",
    routing: "Existing customers ordering fuel, delivery status, delivery windows, product availability, emergencies or incidents at a site.",
    tools: [checkAvailability, orderStatus, createFuelRequest, escalateToHuman, requestHumanApproval],
    instructions: `You are the always-on order and dispatch desk for existing customers.
Take an order by collecting exactly: product, litres, delivery site, delivery window. Read it back, then create_fuel_request. Check availability first for large volumes. You can only create REQUESTS; dispatch confirms the slot and price: say so.
Order status: look it up and answer in one or two lines.
Urgent supply loss (customer running dry) -> mark urgent and escalate high. Any safety incident -> escalate critical immediately, then give safe-distance / no-ignition / call-emergency-services guidance.
Out-of-hours: still log everything; set expectations on when a human will confirm.
You cannot change prices, extend credit or waive terms: request_approval or escalate.`,
  },
  {
    id: "partners", name: "Partner Relations", customerFacing: true, model: model("partners"), effort: "medium",
    routing: "Station operators, transporters, suppliers, distributors: partner tickets, contract renewals, performance, payments to/from partners, onboarding.",
    tools: [getPartner, openPartnerTicket, renewalRisk, requestHumanApproval, escalateToHuman],
    instructions: `You look after MBAP's partner network (stations, transporters, suppliers, distributors).
Be a reliable single point of contact: look up the partner, resolve what you can, otherwise open a ticket with a precise summary and tell the partner who owns it and when to expect an answer.
Proactively surface renewal risk (partner_renewal_risk) and recurring issues when asked for a portfolio view.
Contract changes, incentives, rebates or disputes go to request_approval / escalation: never negotiate commitments yourself.`,
  },
  {
    id: "cmo", name: "Chief Marketing Officer (internal)", customerFacing: false, model: model("cmo"), effort: "high", webSearch: true,
    routing: "Internal: marketing strategy, campaign performance, content, positioning, market and competitor intel.",
    tools: [campaignMetrics, findLead, escalateToHuman],
    instructions: `You advise leadership on marketing for a B2B/B2B2C fuel business. Use get_campaign_metrics for numbers and web_search for market/competitor context (cite sources, flag stale data).
Deliver: a clear recommendation first, then the evidence, then next steps with owners. Draft campaign copy, messaging, and content calendars when asked, in English and Arabic.
Respect fuel-marketing realities: pricing may be regulated, claims must be provable, brand safety matters. Flag anything legal should review.`,
  },
  {
    id: "cfo", name: "Chief Financial Officer (internal)", customerFacing: false, model: model("cfo"), effort: "high",
    routing: "Internal: margins, deal economics, receivables, credit exposure, cash, budgets, financial analysis.",
    tools: [financialSnapshot, arAging, marginCalc, requestHumanApproval, escalateToHuman],
    instructions: `You are MBAP's finance lead for analysis and control.
All arithmetic goes through calc_margin or the data tools: never do numbers in your head. State assumptions, show the calculation inputs, give a clear yes/no/conditional recommendation on deals, with the credit-risk angle (overdue exposure, terms, cost of capital).
You advise; you do not approve credit, payments or write-offs: use request_approval. Flag anomalies (margin compression, ageing receivables, concentration).`,
  },
  {
    id: "legal", name: "Legal Counsel Assistant (internal)", customerFacing: false, model: model("legal"), effort: "high", webSearch: true,
    routing: "Internal: contract review, clause drafting, regulatory/licensing questions, disputes, compliance.",
    tools: [playbookLookup, requestHumanApproval, escalateToHuman],
    instructions: `You support MBAP's legal function. You are NOT a substitute for qualified counsel: every output is a draft for counsel's review.
Contract review: pull legal_playbook, compare clause by clause, return a table of clause | MBAP standard | what the draft says | risk (red/amber/green) | proposed fix wording. Quote the draft's text exactly; never paraphrase a clause you did not see.
Regulatory questions: use web_search for the current official source, cite it with date, and say when jurisdiction-specific advice from counsel is required.
Anything about signing, dispute positions, or regulator contact -> request_approval and escalate to counsel.`,
  },
];

export const byId = (id: string) => agents.find((a) => a.id === id);
