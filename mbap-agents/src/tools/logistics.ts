import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx, isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import * as L from "../core/logistics.js";
import { originOf } from "./quotes.js";

const actor = () => ctx()?.session.actor.kind ?? "external";
const staff = <T>(fn: (i: T) => unknown | Promise<unknown>) => async (i: T) => { if (isExternal()) return NOT_FOR_CUSTOMERS; const r = await fn(i); return typeof r === "string" ? r : JSON.stringify(r); };

export const confirmSaleTool = betaZodTool({
  name: "confirm_sale",
  description: "Record that the customer ACCEPTED a quotation we sent, together with the flight details we need to arrange the fuel. Ask the customer for ALL of these before or while confirming: aircraft type, registration, ETA, ETD (date, time, UTC or local), itinerary, quantity (litres or US gallons), operator name, and the flight crew contact (name and phone or email). Call it with whatever you have: code lists what is still missing (the customer is asked automatically by email; in chat you ask). Only a quotation that was sent and is still valid can be confirmed, and only by the person it was sent to. A quantity more than 10% away from the quotation needs a new quotation (draft_quote). Once complete, the Logistics agent takes over: you do not contact the airfield.",
  inputSchema: z.object({ quoteId: z.string(), aircraftType: z.string().optional(), registration: z.string().optional(), eta: z.string().optional().describe("e.g. 2026-12-20 14:30 UTC"), etd: z.string().optional(), itinerary: z.string().optional(), quantity: z.number().optional(), unit: z.enum(["litres", "usgal"]).optional(), operatorName: z.string().optional(), crewName: z.string().optional(), crewPhone: z.string().optional(), crewEmail: z.string().optional() }),
  run: async (i: any) => {
    const o = originOf() ?? (actor() === "internal" ? ("panel" as const) : null); if (!o) return "REFUSED: no reply address for this conversation.";
    const r = await L.confirmSale(i, o); if (!r.ok) return `REFUSED: ${r.error}.`;
    const need = r.missing.map((k) => L.REQUIRED_LABELS[k]);
    if (isExternal()) return r.missing.length ? `Recorded as ${r.job.id}. Still needed from the customer: ${need.join("; ")}.${o !== "panel" && o.channel === "email" ? " The customer has been sent a list automatically." : " Ask for exactly these."} Do not mention airfield contacts or prices.` : `Confirmed as ${r.job.id}. Our logistics team is arranging the fuelling and will be in touch. State no price.`;
    return JSON.stringify({ job: r.job.id, status: r.job.status, missing: need, airport: r.job.airport });
  },
});
export const listJobsTool = betaZodTool({ name: "list_jobs", description: "Uplift jobs (confirmed sales) with status: awaiting_details, coordinating, confirmed, fuelled, cancelled.", inputSchema: z.object({ status: z.enum(["awaiting_details", "coordinating", "confirmed", "fuelled", "cancelled"]).optional() }), run: staff((i: any) => L.listJobs(i.status).map((j) => ({ id: j.id, status: j.status, airport: j.airport, aircraft: `${j.details.aircraftType ?? ""} ${j.details.registration ?? ""}`.trim(), eta: j.details.eta, litres: j.details.litres, operator: j.details.operatorName, slot: j.confirmedSlot }))) });
export const getJobTool = betaZodTool({ name: "get_job", description: "One job in full: flight details, timeline, the messages sent or waiting, and the parties on file for its airport.", inputSchema: z.object({ id: z.string() }), run: staff((i: any) => { const j = L.getJob(i.id); return j ? { job: j, messages: L.jobMessages(i.id).map((m) => ({ id: m.id, kind: m.kind, to: m.to, status: m.status, subject: m.subject })), parties: L.partiesFor(j.airport) } : "unknown job"; }) });
export const dispatchTool = betaZodTool({ name: "release_job_messages", description: "OWNER ONLY. Send every message waiting for a job (the owner's 'dispatch U-0001'), only when the owner tells you in this conversation.", inputSchema: z.object({ jobId: z.string() }), run: staff((i: any) => L.dispatchJob(i.jobId, actor())) });
export const supplierRecTool = betaZodTool({ name: "supplier_recommendation", description: "Which fuel supplier tellus recommends at an airport for an order, weighing the price against the litres we already bring each supplier worldwide and per continent (volume leverage for better prices later). Also our volume per supplier. Give jobId (U-0003) for an open order, or icao and litres. The owner decides; never present it as decided.", inputSchema: z.object({ jobId: z.string().optional(), icao: z.string().optional(), litres: z.number().positive().optional() }),
  run: staff(async (i: any) => { const V = await import("../core/supplierVolume.js"); const j = i.jobId ? L.getJob(i.jobId) : undefined; if (i.jobId && !j) return "unknown order";
    const icao = j?.airport ?? i.icao; if (!icao) return { volumes: V.supplierVolumes() };
    const { getQuote } = await import("../core/quoting.js"); return { recommendation: V.recommendSupplier(icao, j ? j.details.litres ?? j.quotedLitres : i.litres ?? 10000, { sellUsdPerL: j ? getQuote(j.quoteId)?.priceUsdPerL : undefined }), chosen: j?.supplierName ?? null }; }) });
export const chooseSupplierTool = betaZodTool({ name: "choose_supplier", description: "OWNER ONLY. Record the owner's final choice of fuel supplier for a request (Q-0007) or an order (U-0003), only when the owner tells you in this conversation which supplier to use. The fuel request then goes to that supplier (still only after payment).", inputSchema: z.object({ jobId: z.string().describe("Q-0007 or U-0003"), supplier: z.string().describe("supplier id or exact name") }), run: staff(async (i: any) => (await import("../core/supplierChoice.js")).chooseForRef(i.jobId, i.supplier, actor())) });
export const logisticsTools = [listJobsTool, getJobTool, dispatchTool, supplierRecTool, chooseSupplierTool];
