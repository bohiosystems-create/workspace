import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx } from "../core/context.js";
import { ASK_BOUNDARIES, endAway, getAway, describe, startAway } from "../core/away.js";
import { setClientStyle, undoClientStyle, clientStyle } from "../core/clientStyle.js";
import { getSettings, saveSettings, type QuoteTemplate } from "../core/settings.js";
import { recapText } from "../core/lifecycle.js";
import { setMetered } from "../core/bookings.js";
import { audit } from "../core/audit.js";

const owner = () => (ctx()?.session.actor.kind ?? "external") === "internal";
const REFUSED = "REFUSED: only the owner can do that.";
export const setAwayTool = betaZodTool({
  name: "set_away_mode", description: `OWNER ONLY. The owner says he is away. You MUST have boundaries: a maximum transaction size in litres, specific airports (ICAO), clients to exclude, clients to always say yes to (any mix). If he gave none, call this with none and answer exactly what it returns ("${ASK_BOUNDARIES}"). Inside the boundaries sales and logistics run by themselves; outside, clients are told we cannot help this time. Hard ceiling 240,000 L per away period; never below the floor, only Jet A-1, new suppliers still need him.`,
  inputSchema: z.object({ maxLitres: z.number().optional(), airports: z.array(z.string()).optional(), excludeClients: z.array(z.string()).optional(), alwaysYesClients: z.array(z.string()).optional(), until: z.string().optional().describe("ISO date-time he is back, if he said"), note: z.string().optional() }),
  run: async (i: any) => (!owner() ? REFUSED : startAway({ maxLitres: i.maxLitres, airports: i.airports, excludeClients: i.excludeClients, alwaysYesClients: i.alwaysYesClients }, { until: i.until, note: i.note })),
});
export const endAwayTool = betaZodTool({ name: "end_away_mode", description: "OWNER ONLY. The owner is back: away mode off.", inputSchema: z.object({}), run: async () => (!owner() ? REFUSED : endAway()) });
export const awayStatusTool = betaZodTool({ name: "away_status", description: "OWNER ONLY. Whether away mode is on, its boundaries and litres used.", inputSchema: z.object({}), run: async () => (!owner() ? REFUSED : getAway().active ? describe(getAway()) : "Away mode is off.") });
export const clientStyleTool = betaZodTool({
  name: "set_client_email_style", description: "OWNER ONLY. How client messages should sound, as the owner said it (tone, length, formality, sign-off). Pass the complete instruction; empty string clears it; undo: true goes back one step. Facts, numbers and prices are never affected.",
  inputSchema: z.object({ style: z.string().max(600).optional(), undo: z.boolean().optional() }), run: async (i: any) => (!owner() ? REFUSED : i.undo ? undoClientStyle() : i.style === undefined ? `Current style: ${clientStyle() || "none"}` : setClientStyle(i.style)),
});
const FIELDS = ["signatoryName", "signatoryTitle", "deliveryTerms", "paymentTerms", "taxesText", "cancellationTerms", "qualityDocs", "closing", "productSpec"] as const;
export const quoteTemplateTool = betaZodTool({
  name: "set_quote_template", description: "OWNER ONLY. Change one wording field of the quotation template the clients receive (e.g. closing line, payment terms). Returns the old text so it can be restored.",
  inputSchema: z.object({ field: z.enum(FIELDS), text: z.string().min(1).max(600) }),
  run: async (i: any) => { if (!owner()) return REFUSED; const t = getSettings().quotes.template, old = t[i.field as keyof QuoteTemplate]; (t as any)[i.field] = i.text.trim(); saveSettings(); audit({ type: "quote_template_changed", field: i.field }); return `${i.field} changed. It was: ${old || "(empty)"}`; },
});
export const recapTool = betaZodTool({ name: "recap", description: "OWNER ONLY. Everything waiting for the owner right now (quotes, supplier approvals, ceilings, extra outreach, logistics releases). Also pauses the reminders for an hour.", inputSchema: z.object({}), run: async () => (!owner() ? REFUSED : recapText()) });
export const meteredTool = betaZodTool({
  name: "record_metered_volume", description: "Record the litres METERED on the fuel ticket for a sold quote (Q-0001). Billing and litres sold use the metered volume, never the quoted one.",
  inputSchema: z.object({ quoteId: z.string(), litres: z.number().positive() }), run: async (i: any) => ((ctx()?.session.actor.kind ?? "external") === "external" ? "REFUSED: not for customers." : setMetered(i.quoteId.toUpperCase(), i.litres)),
});
export const lifecycleTools = [setAwayTool, endAwayTool, awayStatusTool, clientStyleTool, quoteTemplateTool, recapTool, meteredTool];
