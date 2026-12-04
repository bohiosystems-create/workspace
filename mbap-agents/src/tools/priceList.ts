import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx, isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import * as PL from "../core/priceList.js";
import { recordPoint } from "../core/marketData.js";

const actor = () => ctx()?.session.actor.kind ?? "external";
const staff = <T>(fn: (i: T) => unknown | Promise<unknown>) => async (i: T) => { if (isExternal()) return NOT_FOR_CUSTOMERS; const r = await fn(i); return typeof r === "string" ? r : JSON.stringify(r); };

export const priceListStatusTool = betaZodTool({ name: "price_list_status", description: "The daily price list sent to clients' operations teams: who is on it, today's prices with the comparison against the best competing price, what has been sent. Read only.", inputSchema: z.object({}), run: staff(() => { const o = PL.priceListOverview(); return { settings: o.settings, recipients: o.recipients, today: o.live.rows, leftOut: o.live.left, batch: o.today && { id: o.today.id, status: o.today.status }, history: o.history }; }) });
export const savePriceListRecipientTool = betaZodTool({ name: "save_price_list_recipient", description: "Owner only: put a client's operations contact on the daily price list (or change their airports). Only people the owner names; never guess an address.", inputSchema: z.object({ name: z.string(), company: z.string().optional(), email: z.string(), airports: z.array(z.string()).optional().describe("ICAO codes they fly to; empty = every airport we serve") }), run: staff((i: { name: string; company?: string; email: string; airports?: string[] }) => PL.saveRecipient({ ...i, company: i.company ?? "", airports: i.airports ?? [] }, actor())) });
export const removePriceListRecipientTool = betaZodTool({ name: "remove_price_list_recipient", description: "Owner only: take someone off the daily price list.", inputSchema: z.object({ emailOrId: z.string() }), run: staff((i: { emailOrId: string }) => PL.removeRecipient(i.emailOrId, actor())) });
export const recordCompetitorPriceTool = betaZodTool({
  name: "record_competitor_price",
  description: "Owner only: record a competing Jet A-1 into-plane price you have evidence for (a quote a client showed us, a posted price). It feeds the comparison in the daily price list, where clients see only the best figure, its date and how many sources, never the competitor's name. Needs a date and where it came from.",
  inputSchema: z.object({ airport: z.string(), usdPerLitre: z.number().positive(), observedDate: z.string().describe("YYYY-MM-DD the price applied"), source: z.string().describe("who or what it came from, for example 'client quote, Safari Air'"), note: z.string().optional().describe("what is included: taxes, delivery") }),
  run: staff((i: { airport: string; usdPerLitre: number; observedDate: string; source: string; note?: string }) => { if (actor() !== "internal") return "REFUSED: only the owner records competitor prices."; const r = recordPoint({ kind: "airport_price", name: "Jet A-1 into-plane", airport: i.airport, value: i.usdPerLitre, unit: "USD/L", observedDate: i.observedDate, sourceName: i.source.slice(0, 80), sourceUrl: "owner-entered", note: i.note }); return r.ok ? `Recorded${r.suspect ? " (flagged as unusual)" : ""}.` : `REFUSED: ${r.error}`; }),
});
export const priceListTools = [priceListStatusTool, savePriceListRecipientTool, removePriceListRecipientTool, recordCompetitorPriceTool];
