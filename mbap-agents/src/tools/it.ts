import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { ctx, isExternal, NOT_FOR_CUSTOMERS } from "../core/context.js";
import { advise, costForMonth, dailyLlm, forecast, inventory, removeItem, upsertItem } from "../core/itcosts.js";
import { alternatives, loadCatalog } from "../core/modelCatalog.js";
import { CATEGORIES, listFindings, saveFinding, setFindingStatus } from "../core/toolFindings.js";
import { loadJson } from "../core/persist.js";
import { parsePeriod } from "../core/ledger.js";

const read = <T>(fn: (i: T) => unknown) => async (i: T) => { if (isExternal()) return NOT_FOR_CUSTOMERS; try { return JSON.stringify(fn(i)); } catch (e) { return `Error: ${String((e as Error).message ?? e)}`; } };
const owner = () => ctx()?.session.actor.kind === "internal";

export const itCostSummaryTool = betaZodTool({
  name: "it_cost_summary",
  description: "What the agents and infrastructure cost: per month, model spend by agent and model (calls, tokens, cached tokens, web searches, cost in USD as reported by the provider), inventory lines (fixed, metered, unpriced), total, the month's forecast against budget, and the last days of daily model spend. Costs the system cannot price are listed as unpriced, never guessed.",
  inputSchema: z.object({ period: z.string().default("this-month").describe("2026-11, 2026-Q4, YTD, last-month, this-month") }),
  run: read((i: any) => { const p = parsePeriod(i.period); const months = p.months.map(costForMonth); return { period: p.label, totalUsd: +months.reduce((t, m) => t + m.totalUsd, 0).toFixed(2), months, forecast: forecast(), daily: dailyLlm() }; }),
});
export const itAdviceTool = betaZodTool({
  name: "it_advice",
  description: "Savings findings computed from measured spend: cheaper model candidates per agent (price-only: quality must be tested), weak prompt caching, search-heavy agents, unpriced or idle subscriptions, renewals, concentration, budget overrun and spend spikes. Each has an estimated monthly saving, confidence and how to verify.",
  inputSchema: z.object({}),
  run: read(() => ({ catalogue: loadCatalog().fetched || "not fetched yet", advice: advise() })),
});
export const itInventoryTool = betaZodTool({ name: "it_inventory", description: "The stack inventory: every tool and service with billing type, cost (null = unknown), usage metric, renewal date and notes.", inputSchema: z.object({}), run: read(() => inventory()) });
export const itUpsertTool = betaZodTool({
  name: "it_upsert_item",
  description: "Add or update a tool/service in the inventory with its real cost from an invoice the owner gives you (billing monthly | annual | usage | free; costUsd per month, per year or fixed; unitCostUsd for metered usage). Only the owner can change it.",
  inputSchema: z.object({ id: z.string().regex(/^[a-z0-9_-]{2,40}$/), name: z.string().max(100), category: z.string().max(40), purpose: z.string().max(200), billing: z.enum(["monthly", "annual", "usage", "free"]), costUsd: z.number().nonnegative().nullable(), startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), usageType: z.enum(["llm", "tts_chars", "stt_calls", "whatsapp_template", "whatsapp_text", "fullenrich_contacts", "email_sent"]).optional(), unitCostUsd: z.number().nonnegative().nullable().optional(), url: z.string().url().optional(), notes: z.string().max(300).optional() }),
  run: async (i: any) => (owner() ? (upsertItem(i), `Saved ${i.id}.`) : "REFUSED: only the owner can change the inventory."),
});
export const itRemoveTool = betaZodTool({ name: "it_remove_item", description: "Remove an inventory item (service cancelled).", inputSchema: z.object({ id: z.string() }), run: async (i: any) => (owner() ? (removeItem(i.id) ? "Removed." : "No such item.") : "REFUSED: only the owner can change the inventory.") });
export const modelSearchTool = betaZodTool({
  name: "model_search",
  description: "Search the live model catalogue (OpenRouter) by price and capability: maximum input/output price per million tokens, tools, reasoning, minimum context, name text. Prices only: it says nothing about quality. Use it to find candidates, then recommend a bake-off.",
  inputSchema: z.object({ query: z.string().optional(), maxInPerM: z.number().optional(), maxOutPerM: z.number().optional(), needTools: z.boolean().default(true), needReasoning: z.boolean().default(false), minContext: z.number().default(0), limit: z.number().int().min(1).max(25).default(12) }),
  run: read((i: any) => ({ catalogue: loadCatalog().fetched || "not fetched yet", models: loadCatalog().models.filter((m) => m.inPerM > 0 && (!i.query || m.id.toLowerCase().includes(i.query.toLowerCase()) || m.name.toLowerCase().includes(i.query.toLowerCase())) && (!i.maxInPerM || m.inPerM <= i.maxInPerM) && (!i.maxOutPerM || m.outPerM <= i.maxOutPerM) && (!i.needTools || m.tools) && (!i.needReasoning || m.reasoning) && m.ctx >= i.minContext).sort((a, b) => a.inPerM + a.outPerM - (b.inPerM + b.outPerM)).slice(0, i.limit) })),
});
export const catalogChangesTool = betaZodTool({ name: "catalog_changes", description: "What changed in the model catalogue at the last refresh: new models, removed models, price changes of 10% or more.", inputSchema: z.object({}), run: read(() => loadJson("model-catalog-last-diff", { at: null, added: [], removed: [], priceChanges: [] })) });
export const altForTool = betaZodTool({ name: "model_alternatives", description: "Cheaper models than a given one that meet hard requirements (tools, reasoning, context). inShare = share of input tokens in the agent's traffic (0-1).", inputSchema: z.object({ model: z.string(), inShare: z.number().min(0).max(1).default(0.85), needReasoning: z.boolean().default(true), minContext: z.number().default(200000) }), run: read((i: any) => alternatives(i.model, { inShare: i.inShare }, { needTools: true, needReasoning: i.needReasoning, minCtx: i.minContext, limit: 8 })) });
export const saveFindingTool = betaZodTool({
  name: "save_tool_finding",
  description: "Record ONE tool, service or price finding from your market research with its source: what it is, its published pricing (exactly as the page states, with date), why it matters for MBAP's agent stack, and how it compares with what MBAP uses now. Only record what a page says; vendor claims are claims. Duplicates are ignored.",
  inputSchema: z.object({ category: z.enum(CATEGORIES), name: z.string().max(100), summary: z.string().max(400), pricing: z.string().max(300), url: z.string().url(), whyItMatters: z.string().max(300), versusCurrent: z.string().max(300), confidence: z.enum(["high", "medium", "low"]) }),
  run: async (i: any) => { if (isExternal()) return NOT_FOR_CUSTOMERS; const r = saveFinding(i); return r.duplicate ? `Already recorded as ${r.id}.` : `Saved ${r.id}.`; },
});
export const listFindingsTool = betaZodTool({ name: "list_tool_findings", description: "Tool findings recorded in the last N days (check before researching, to avoid repeats).", inputSchema: z.object({ days: z.number().int().min(1).max(365).default(90) }), run: read((i: any) => listFindings(i.days)) });
export const findingStatusTool = betaZodTool({ name: "set_finding_status", description: "Mark a finding adopt / ignore / new, only when the owner decides.", inputSchema: z.object({ id: z.string(), status: z.enum(["new", "adopt", "ignore"]) }), run: async (i: any) => (owner() ? (setFindingStatus(i.id, i.status) ? "Updated." : "No such finding.") : "REFUSED: only the owner decides.") });
export const itTools = [itCostSummaryTool, itAdviceTool, itInventoryTool, itUpsertTool, itRemoveTool, modelSearchTool, catalogChangesTool, altForTool, saveFindingTool, listFindingsTool, findingStatusTool];
