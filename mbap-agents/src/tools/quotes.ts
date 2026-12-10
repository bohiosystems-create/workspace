import { getAirport } from "../data/airports.js";
import { airportFromText } from "../core/extract.js";
import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx, isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import * as Q from "../core/quoting.js";
import { priceFor } from "../core/dailyPrice.js";
import { digits } from "../core/whatsapp.js";

const actor = () => ctx()?.session.actor.kind ?? "external";
/** Who is asking, from the conversation itself. The model can never name a different recipient for a customer's quote. */
export function originOf(): Q.Origin | null {
  const id = ctx()?.session.id ?? "", m = /^quote:email:(.+?)(?:\|(.*))?$/.exec(id) ?? /^em:(.+)$/.exec(id);
  if (m) return { channel: "email", email: m[1].toLowerCase(), mailbox: undefined, subject: m[2] };
  const sm = /^quote:sms:(\d{6,})$/.exec(id); if (sm) return { channel: "sms", phone: sm[1] };
  const w = /^wa:[^:]*:(\d{6,})$/.exec(id); if (w) return { channel: "whatsapp", phone: w[1] };
  return null;
}
const mine = (): Q.Quote[] => { const o = originOf(); return o ? Q.openQuotesFor({ email: o.email, phone: o.phone }) : []; };

export const draftQuoteTool = betaZodTool({
  name: "draft_quote",
  description: "Turn a request for jet fuel into a quotation draft. Give what the customer said: airport (name or ICAO/IATA), litres, uplift date, aircraft, company, name. Code sets the price from today's sheet and fills the template; the owner approves before anything is sent. Missing airport or litres: the customer gets a short question automatically. Pass id to complete an earlier draft. If a customer asks for a lower price, record it as requestedPriceUsdPerL and use negotiate_quote. NEVER state a price to a customer yourself.",
  inputSchema: z.object({ airport: z.string().optional(), fullTank: z.boolean().optional().describe("the customer asked for a full tank of their aircraft and gave no quantity: code takes the litres from the tank table"), litres: z.number().optional(), mass: z.number().optional().describe("ONLY if the client wrote the quantity in kg or lb: the number they gave; code converts with the supplier density and refuses without it"), massUnit: z.enum(["kg", "lb"]).optional(), product: z.string().optional().describe("default Jet A-1"), upliftDate: z.string().optional(), aircraft: z.string().optional(), company: z.string().optional(), contactName: z.string().optional(), requestSummary: z.string().optional().describe("One line of what they asked"), requestedPriceUsdPerL: z.number().optional(), unit: z.enum(["litres", "usgal"]).optional().describe("The unit of the quantity the customer gave: litres (default) or US gallons"), id: z.string().optional(), customerEmail: z.string().optional().describe("Owner only: for a request the owner dictates"), customerPhone: z.string().optional().describe("Owner only") }),
  run: async (i: any) => {
    const o = originOf() ?? (actor() === "internal" ? ((i.customerEmail || i.customerPhone) ? { channel: "panel" as const, email: i.customerEmail, phone: i.customerPhone ? digits(i.customerPhone) : undefined } : null) : null);
    if (!o) return "REFUSED: no reply address for this request.";
    if (i.unit === "usgal" && i.litres) i = { ...i, litres: Math.round(i.litres * 3.785411784) };
    if (i.airport && !getAirport(String(i.airport))) { const a = airportFromText(String(i.airport)); i = { ...i, airport: a.icao ?? (a.question ? undefined : i.airport), airportQuestion: a.question }; } // a place name, not a code: a city with two served airports is asked about, never guessed
    const r = Q.draftQuote(i, o); if (!r.ok) return `REFUSED: ${r.error}.`;
    const q = r.quote; void Q.notifyAfter(q);
    if (q.status === "declined") return isExternal() ? `Recorded as ${q.id}. m.b.a.p. sells Jet A-1 only: the customer is told by code that we cannot quote that product. Do not offer another product and state no price.` : JSON.stringify({ id: q.id, status: q.status, flags: q.flags });
    if (isExternal()) return q.status === "needs_info" ? `Recorded as ${q.id}. We still need: ${q.missing.join("; ")}. Ask for just that. State no price.` : `Recorded as ${q.id}. Our team is preparing the quotation. Promise no time to the customer. State no price.`;
    return JSON.stringify({ id: q.id, status: q.status, airport: q.airport, litres: q.litres, priceUsdPerL: q.priceUsdPerL, flags: q.flags, missing: q.missing, note: q.status === "pending_owner" ? "waiting for the owner" : "the customer was asked for the missing details" });
  },
});
export const negotiateQuoteTool = betaZodTool({
  name: "negotiate_quote",
  description: "The customer asked for a lower price on a quote. Pass the quote id and the price per litre (USD) they asked for. Code decides what can be offered, within limits you cannot see, and prepares a revised quotation for the owner's approval. It returns whether we counter, accept their number or have reached the limit (then the owner decides). Never say a price to the customer until a quotation is sent.",
  inputSchema: z.object({ id: z.string(), askUsdPerL: z.number().positive() }),
  run: async (i: any) => { const o = originOf() ?? (actor() === "internal" ? { channel: "panel" as const } : null); if (!o) return "REFUSED: no reply address for this request."; const r = Q.negotiate(i.id, i.askUsdPerL, o); if (!r.ok) return `REFUSED: ${r.error}.`; void Q.notifyAfter(Q.getQuote(r.quoteId)!); return JSON.stringify(isExternal() ? { decision: r.decision, message: r.message } : r); },
});
export const clientSaidNoTool = betaZodTool({
  name: "client_said_no", description: "The customer turned a quotation down (too expensive, no thanks) and named no price. The sales agent goes to the CFO: code offers the lowest price allowed (the floor, never below), prepares a revised quotation for the owner's approval and restarts the cycle. If we are already at the floor it says so and the owner decides.",
  inputSchema: z.object({ id: z.string() }),
  run: async (i: any) => { const o = originOf() ?? (actor() === "internal" ? { channel: "panel" as const } : null); if (!o) return "REFUSED: no reply address for this request."; const r = Q.negotiate(i.id, 0.0001, o); if (!r.ok) return `REFUSED: ${r.error}.`; void Q.notifyAfter(Q.getQuote(r.quoteId)!).catch(() => undefined); return r.decision === "hold" ? "Already at the lowest price we can offer: the owner decides. Tell the customer nothing about prices." : `The CFO prepared a lower price (${r.offerUsdPerL}/L): the revised quotation ${r.quoteId} is with the owner for approval. State no price to the customer until it is sent.`; },
});
export const myQuotesTool = betaZodTool({
  name: "list_my_quotes",
  description: "Quotations for the person you are talking to (status, airport, litres; the price only once a quotation was sent). The owner sees all of them.",
  inputSchema: z.object({}),
  run: async () => JSON.stringify((actor() === "internal" ? Q.listQuotes() : mine()).slice(0, 30).map((q) => ({ id: q.id, status: q.status, airport: q.airport, litres: q.litres, missing: q.missing, ...(q.sent || actor() === "internal" ? { priceUsdPerL: q.priceUsdPerL, validUntil: q.validUntil } : {}), ...(actor() === "internal" ? { flags: q.flags } : {}) }))),
});
export const todaysPriceTool = betaZodTool({
  name: "todays_price",
  description: "Today's selling price per litre (USD) at an airport from the CFO's sheet, for your own understanding of a request. Never repeat it to a customer: they receive prices only in a sent quotation.",
  inputSchema: z.object({ airport: z.string() }),
  run: async (i: any) => { if (isExternal()) return NOT_FOR_CUSTOMERS; const r = priceFor(String(i.airport).trim().toUpperCase()); return r ? JSON.stringify({ icao: r.icao, sellUsdPerL: r.sellUsdPerL, confirmedToday: !r.stale }) : "No price for that airport today."; },
});
const owner = <T>(fn: (i: T) => unknown | Promise<unknown>) => async (i: T) => { if (actor() !== "internal") return "REFUSED: only the owner can approve, edit or decline quotes."; const r = await fn(i); return typeof r === "string" ? r : JSON.stringify(r); };
export const decideQuoteTool = betaZodTool({ name: "decide_quote", description: "OWNER ONLY. Approve (sends the quotation to the customer now) or decline a quote, only when the owner tells you in this conversation.", inputSchema: z.object({ id: z.string(), decision: z.enum(["approve", "decline"]), note: z.string().optional() }), run: owner((i: any) => (i.decision === "approve" ? Q.approveQuote(i.id, "internal") : Q.declineQuote(i.id, i.note, "internal"))) });
export const editQuoteTool = betaZodTool({ name: "edit_quote", description: "OWNER ONLY. Change the price per litre, litres or validity (days) of a quote waiting for approval. Prices below today's floor are refused, unless the owner says this is a strategic client (strategic: true), which allows down to the absolute floor.", inputSchema: z.object({ id: z.string(), priceUsdPerL: z.number().optional(), litres: z.number().optional(), validityDays: z.number().optional(), strategic: z.boolean().optional() }), run: owner((i: any) => Q.editQuote(i.id, i, "internal")) });
export const setClientPriceTool = betaZodTool({ name: "set_client_price", description: "OWNER ONLY. Record what the client pays today (USD per litre) for a quote. If our price cannot beat it, the quote is flagged and a task is raised so the owner can negotiate with suppliers. The quote is still sent.", inputSchema: z.object({ id: z.string(), usdPerL: z.number().optional(), usdPerUsGallon: z.number().optional() }), run: async (i: any) => { if (actor() !== "internal") return NOT_FOR_CUSTOMERS; const v = i.usdPerL ?? (i.usdPerUsGallon ? i.usdPerUsGallon / Q.GAL_L : undefined); return v ? Q.setClientPrice(i.id, v) : "give the price per litre or per US gallon"; } });
export const reviewQuoteTool = betaZodTool({
  name: "review_quote",
  description: "The sales review of a quotation the CFO price sheet prepared: compare it with the customer's own message. Check: the airport is the one they asked for (and only one airport per quote), the quantity and unit are what they wrote (gallons are not litres), nothing they asked for is missing or ignored (a price request, a date, a second airport), the product is Jet A-1. Verdict ok only if everything matches; otherwise issues with each problem in one line. You do not change the quote.",
  inputSchema: z.object({ id: z.string(), verdict: z.enum(["ok", "issues"]), issues: z.array(z.string()).default([]) }),
  run: async (i: any) => { if (actor() === "external") return NOT_FOR_CUSTOMERS; return Q.reviewQuote(i.id, i.verdict, i.issues, actor()); },
});
export const quoteContextTool = betaZodTool({
  name: "quote_context",
  description: "A prepared quotation with the customer's original message and the results of the code's checks, for review. Internal.",
  inputSchema: z.object({ id: z.string() }),
  run: async (i: any) => { if (actor() === "external") return NOT_FOR_CUSTOMERS; const q = Q.getQuote(i.id); return q ? JSON.stringify({ id: q.id, status: q.status, customerMessage: q.requestText ?? q.request, summaryByIntakeAgent: q.request, airport: q.airport, litres: q.litres, priceUsdPerL: q.priceUsdPerL, totalUsd: q.totalUsd, validUntil: q.validUntil, requestedPrice: q.requestedPrice, upliftDate: q.upliftDate, aircraft: q.aircraft, flags: q.flags, checks: q.checks }) : "unknown quote"; },
});
/** The owner tells the owner desk what to answer a client: it goes as a reply in that client's own email thread (or on their channel), signed by the desk. */
export const replyToClientTool = betaZodTool({
  name: "reply_to_client",
  description: "OWNER ONLY. Send a message to the client of a quote (Q-0007) or order (U-0002), as a reply in the client's own email thread (or on WhatsApp/SMS if that is how they wrote). Use it when the owner tells you to answer a client. Write the message in plain words as the owner asked; no price unless the owner gave it, nothing internal (cost, margin, floor, supplier names). The desk signature is added by code.",
  inputSchema: z.object({ ref: z.string().describe("Q-0007 or U-0002"), message: z.string().min(2).max(2000) }),
  run: async (i: { ref: string; message: string }) => {
    if (actor() !== "internal") return NOT_FOR_CUSTOMERS;
    const ref = i.ref.trim().toUpperCase(), { getJob } = await import("../core/logistics.js"), q = /^U-\d+$/.test(ref) ? Q.getQuote(getJob(ref)?.quoteId ?? "") : Q.getQuote(ref); if (!q) return `REFUSED: no quote or order ${ref}.`;
    const { looksInternal } = await import("../core/instinctRelay.js"), { signed } = await import("../core/clientWriter.js");
    if (looksInternal(i.message) || /\b(margin|floor|our cost|supplier)\b/i.test(i.message)) return "REFUSED: the message contains internal wording (cost, margin, floor or supplier). Rewrite it without that.";
    try { const via = await Q.messageClient(q.id, `Re: ${q.threadSubject?.replace(/^re:\s*/i, "") ?? "your fuel request"} (${ref})`, signed(i.message)); return `Sent to ${q.contact.email ?? q.contact.phone} (${via}${q.thread ? ", in their email thread" : ""}).`; }
    catch (e) { return `FAILED: ${String((e as Error).message ?? e).slice(0, 200)}`; }
  },
});
export const quoteTools = [clientSaidNoTool, reviewQuoteTool, quoteContextTool, draftQuoteTool, negotiateQuoteTool, myQuotesTool, todaysPriceTool, decideQuoteTool, editQuoteTool, setClientPriceTool];
