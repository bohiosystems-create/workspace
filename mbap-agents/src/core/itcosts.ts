import { loadJson, saveJson } from "./persist.js";
import { getSettings } from "./settings.js";
import { alternatives, loadCatalog, priceOf } from "./modelCatalog.js";
import { readUsage, type UsageType } from "./usage.js";

/**
 * What it costs to run the agents. Sources: MEASURED model spend (the provider's own cost per call), METERED services (ElevenLabs, WhatsApp, FullEnrich),
 * and a stack INVENTORY of fixed subscriptions. Unknown costs are reported as unknown, never guessed.
 */
export interface Item { id: string; name: string; category: string; purpose: string; billing: "monthly" | "annual" | "usage" | "free"; costUsd: number | null; startDate?: string; usageType?: UsageType; unitCostUsd?: number | null; url?: string; notes?: string }
export const SEED: Item[] = [
  { id: "openrouter", name: "OpenRouter (models + web search)", category: "llm", purpose: "All agent reasoning and web search", billing: "usage", costUsd: null, url: "https://openrouter.ai", notes: "Measured per call from the provider's reported cost: nothing to enter." },
  { id: "microsoft365", name: "Microsoft 365 / Exchange Online (agent mailboxes, calendar)", category: "email", purpose: "Agent mailboxes, sending, owner calendar", billing: "monthly", costUsd: null, notes: "Shared mailboxes need no licence. Enter any licence or add-on cost." },
  { id: "whatsapp", name: "WhatsApp Business Cloud API (Meta)", category: "messaging", purpose: "Agent chats, customer care", billing: "usage", costUsd: null, usageType: "whatsapp_template", unitCostUsd: null, notes: "Meta charges per template message by country. Enter the rate to price usage." },
  { id: "elevenlabs", name: "ElevenLabs (voice)", category: "voice", purpose: "Speech to text, text to speech", billing: "monthly", costUsd: null, usageType: "tts_chars" },
  { id: "fullenrich", name: "FullEnrich (contact data)", category: "data", purpose: "Prospect contact enrichment", billing: "usage", costUsd: null, usageType: "fullenrich_contacts", unitCostUsd: null },
  { id: "duffel", name: "Duffel (flights and hotels)", category: "travel", purpose: "Travel assistant", billing: "usage", costUsd: null, notes: "Per-booking fees: enter if any." },
  { id: "hosting", name: "Server hosting (control panel, scheduler)", category: "hosting", purpose: "Runs the agents 24/7", billing: "monthly", costUsd: null },
  { id: "domain", name: "Domain, DNS and TLS", category: "hosting", purpose: "Public address for the panel and WhatsApp webhook", billing: "annual", costUsd: null },
];
export const inventory = (): Item[] => loadJson<Item[]>("it-inventory", SEED);
export function upsertItem(i: Item) { const all = inventory(), k = all.findIndex((x) => x.id === i.id); if (k >= 0) all[k] = { ...all[k], ...i }; else all.push(i); saveJson("it-inventory", all); return i; }
export function removeItem(id: string) { const all = inventory(), n = all.filter((x) => x.id !== id); saveJson("it-inventory", n); return n.length !== all.length; }

const monthRange = (month: string) => { const s = new Date(month + "-01T00:00:00Z"), e = new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() + 1, 1)); return { start: s.toISOString(), end: e.toISOString(), days: Math.round((e.getTime() - s.getTime()) / 864e5) }; };
export interface AgentCost { agent: string; model: string; calls: number; inTok: number; outTok: number; cacheRead: number; searches: number; costUsd: number; unpricedCalls: number }
export interface MonthCost { month: string; llmUsd: number; fixedUsd: number; usageUsd: number; totalUsd: number; byAgent: AgentCost[]; lines: { id: string; name: string; usd: number | null; basis: string }[]; unpriced: string[]; unpricedLlmCalls: number }

export function costForMonth(month: string): MonthCost {
  const { start, end } = monthRange(month), ev = readUsage(start, end);
  const agents = new Map<string, AgentCost>();
  for (const u of ev.filter((x) => x.type === "llm")) {
    const k = `${u.agent}|${u.model}`; const a = agents.get(k) ?? { agent: u.agent ?? "?", model: u.model ?? "?", calls: 0, inTok: 0, outTok: 0, cacheRead: 0, searches: 0, costUsd: 0, unpricedCalls: 0 };
    a.calls++; a.inTok += u.inTok ?? 0; a.outTok += u.outTok ?? 0; a.cacheRead += u.cacheRead ?? 0; a.searches += u.searches ?? 0; if (typeof u.costUsd === "number") a.costUsd += u.costUsd; else a.unpricedCalls++; agents.set(k, a);
  }
  const byAgent = [...agents.values()].map((a) => ({ ...a, costUsd: +a.costUsd.toFixed(4) })).sort((a, b) => b.costUsd - a.costUsd);
  const llmUsd = +byAgent.reduce((t, a) => t + a.costUsd, 0).toFixed(4);
  let fixed = 0, usage = 0; const lines: MonthCost["lines"] = [], unpriced: string[] = [];
  for (const it of inventory()) {
    if (it.startDate && it.startDate.slice(0, 7) > month) continue;
    if (it.id === "openrouter") { lines.push({ id: it.id, name: it.name, usd: llmUsd, basis: "measured per call" }); continue; }
    if (it.billing === "free") { lines.push({ id: it.id, name: it.name, usd: 0, basis: "free" }); continue; }
    if (it.billing === "usage") {
      const qty = it.usageType ? ev.filter((x) => x.type === it.usageType).reduce((t, x) => t + x.qty, 0) : 0;
      if (it.unitCostUsd == null && it.costUsd == null) { unpriced.push(it.name); lines.push({ id: it.id, name: it.name, usd: null, basis: `unpriced (${qty} ${it.usageType ?? "units"} recorded)` }); continue; }
      const usd = it.unitCostUsd != null ? qty * it.unitCostUsd : (it.costUsd ?? 0); usage += usd; lines.push({ id: it.id, name: it.name, usd: +usd.toFixed(4), basis: it.unitCostUsd != null ? `${qty} x ${it.unitCostUsd}` : "fixed" }); continue;
    }
    if (it.costUsd == null) { unpriced.push(it.name); lines.push({ id: it.id, name: it.name, usd: null, basis: "unpriced" }); continue; }
    const usd = it.billing === "annual" ? it.costUsd / 12 : it.costUsd; fixed += usd; lines.push({ id: it.id, name: it.name, usd: +usd.toFixed(4), basis: it.billing === "annual" ? "annual / 12" : "monthly" });
  }
  return { month, llmUsd, fixedUsd: +fixed.toFixed(2), usageUsd: +usage.toFixed(4), totalUsd: +(llmUsd + fixed + usage).toFixed(2), byAgent, lines, unpriced, unpricedLlmCalls: byAgent.reduce((t, a) => t + a.unpricedCalls, 0) };
}
/** Cost line used by the P&L: the same numbers the IT manager reports. */
export const itCostForMonth = (month: string) => costForMonth(month).totalUsd;

export function forecast(now = new Date()) {
  const month = now.toISOString().slice(0, 7), { days } = monthRange(month), elapsed = now.getUTCDate() - 1 + now.getUTCHours() / 24 + now.getUTCMinutes() / 1440, c = costForMonth(month);
  // Project from the trailing 7-day rate, not from the days elapsed this month: early in the month one busy day must not be multiplied by 30.
  const last7 = readUsage(new Date(now.getTime() - 7 * 864e5).toISOString()).filter((u) => u.type === "llm" && typeof u.costUsd === "number").reduce((t, u) => t + u.costUsd!, 0) / 7, usageRate = c.usageUsd / Math.max(elapsed, 3);
  const projected = +(c.totalUsd + (last7 + usageRate) * Math.max(0, days - elapsed)).toFixed(2), budget = getSettings().it.budgetMonthlyUsd;
  return { month, soFar: c.totalUsd, projected, budget: budget || null, overBudget: budget > 0 && projected > budget, pctOfBudget: budget > 0 ? +(100 * projected / budget).toFixed(0) : null };
}
export function dailyLlm(now = new Date(), days = 8): { date: string; usd: number }[] {
  const since = new Date(now.getTime() - days * 864e5).toISOString(), by = new Map<string, number>();
  for (const u of readUsage(since)) if (u.type === "llm" && typeof u.costUsd === "number") by.set(u.ts.slice(0, 10), (by.get(u.ts.slice(0, 10)) ?? 0) + u.costUsd);
  return [...by.entries()].sort().map(([date, usd]) => ({ date, usd: +usd.toFixed(4) }));
}

export interface Advice { id: string; type: "model" | "cache" | "search" | "unpriced" | "idle" | "concentration" | "budget" | "renewal" | "spike"; severity: "info" | "watch" | "act"; title: string; detail: string; savingUsdPerMonth?: number; confidence: "high" | "medium" | "low"; verify: string }
export const SEARCH_COST = () => Number(process.env.OR_SEARCH_COST_USD ?? 0.007); // Exa via OpenRouter, from OpenRouter's published pricing; update if you change engine

/** Deterministic savings detectors. Savings are ESTIMATES from measured spend; model swaps are price-only until quality is tested. */
export function advise(now = new Date()): Advice[] {
  const out: Advice[] = [], since = new Date(now.getTime() - 30 * 864e5), month = now.toISOString().slice(0, 7);
  const ev = readUsage(since.toISOString()).filter((u) => u.type === "llm");
  const per = new Map<string, { agent: string; model: string; calls: number; inTok: number; outTok: number; cacheRead: number; searches: number; cost: number }>();
  for (const u of ev) { const k = `${u.agent}|${u.model}`, a = per.get(k) ?? { agent: u.agent ?? "?", model: u.model ?? "?", calls: 0, inTok: 0, outTok: 0, cacheRead: 0, searches: 0, cost: 0 }; a.calls++; a.inTok += u.inTok ?? 0; a.outTok += u.outTok ?? 0; a.cacheRead += u.cacheRead ?? 0; a.searches += u.searches ?? 0; a.cost += u.costUsd ?? 0; per.set(k, a); }
  const total = [...per.values()].reduce((t, a) => t + a.cost, 0);
  for (const a of per.values()) {
    if (a.cost >= 1) {
      const mix = { inShare: a.inTok + a.outTok > 0 ? a.inTok / (a.inTok + a.outTok) : 0.8 }, alts = alternatives(a.model, mix, { needTools: true, needReasoning: true, minCtx: 200_000, limit: 3 });
      if (alts.length) out.push({ id: `model:${a.agent}`, type: "model", severity: a.cost >= 20 ? "act" : "watch", title: `${a.agent}: cheaper models exist for the ${a.model} workload`, detail: `Last 30 days: $${a.cost.toFixed(2)} over ${a.calls} calls. Candidates meeting tools, reasoning and 200k context: ${alts.map((x) => `${x.id} ($${x.inPerM}/$${x.outPerM} per M tokens, about ${x.savingPct}% cheaper)`).join("; ")}.`, savingUsdPerMonth: +(a.cost * alts[0].savingPct / 100).toFixed(2), confidence: "low", verify: "Price only. Run the same 20 real tasks on the candidate and compare quality (accuracy, invented facts, tool use) before any switch; set MODEL_<AGENT> only if it passes." });
    }
    const ratio = a.inTok ? a.cacheRead / a.inTok : 1, price = priceOf(a.model);
    if (a.inTok >= 300_000 && ratio < 0.2 && price) { const save = (a.inTok * price.inPerM / 1e6) * (0.6 - ratio) * 0.9; if (save >= 0.5) out.push({ id: `cache:${a.agent}`, type: "cache", severity: "watch", title: `${a.agent}: little prompt caching (${(100 * ratio).toFixed(0)}% of input tokens)`, detail: `The large shared prefix (company profile, rules, role, tool list) should be cached. Check that the model supports caching, the prefix is byte-identical between calls, and calls to the same agent happen close together.`, savingUsdPerMonth: +save.toFixed(2), confidence: "medium", verify: "After a change, compare the cached share of input tokens for a week; the estimate assumes it reaches about 60%." }); }
    const spc = a.calls ? a.searches / a.calls : 0;
    if (spc > 8 && a.searches > 100) out.push({ id: `search:${a.agent}`, type: "search", severity: "watch", title: `${a.agent}: ${spc.toFixed(1)} web searches per call`, detail: `${a.searches} searches in 30 days at about $${SEARCH_COST()} each (engine pricing; the cost is already inside the model bill). Lower the per-run search limit or tighten the prompt's scope.`, savingUsdPerMonth: +((a.searches - a.calls * 8) * SEARCH_COST()).toFixed(2), confidence: "medium", verify: "Reduce webSearchUses for that agent and check the findings per run do not drop." });
    if (total > 5 && a.cost / total > 0.5) out.push({ id: `conc:${a.agent}`, type: "concentration", severity: "info", title: `${a.agent} is ${(100 * a.cost / total).toFixed(0)}% of model spend`, detail: `$${a.cost.toFixed(2)} of $${total.toFixed(2)} in 30 days. Optimise this agent first.`, confidence: "high", verify: "Look at its prompt length, tool results size and run frequency." });
  }
  const c = costForMonth(month); if (c.unpriced.length) out.push({ id: "unpriced", type: "unpriced", severity: "info", title: `${c.unpriced.length} cost line(s) have no price`, detail: `Totals exclude: ${c.unpriced.join("; ")}. Enter the real cost in the inventory so the P&L and budget are complete.`, confidence: "high", verify: "Add the amount from the latest invoice." });
  const usageSince = readUsage(new Date(now.getTime() - 60 * 864e5).toISOString());
  for (const it of inventory()) {
    if (it.billing === "monthly" && it.costUsd && it.usageType && !usageSince.some((u) => u.type === it.usageType)) out.push({ id: `idle:${it.id}`, type: "idle", severity: "act", title: `${it.name} shows no usage in 60 days`, detail: `Costs $${it.costUsd}/month but nothing was recorded for ${it.usageType}. Cancel or downgrade if it is not needed.`, savingUsdPerMonth: it.costUsd, confidence: "medium", verify: "Check the vendor's own usage page before cancelling." });
    if (it.billing === "annual" && it.costUsd && it.startDate) { const ren = new Date(it.startDate); ren.setUTCFullYear(now.getUTCFullYear()); if (ren < now) ren.setUTCFullYear(now.getUTCFullYear() + 1); const d = Math.round((ren.getTime() - now.getTime()) / 864e5); if (d <= 60) out.push({ id: `renewal:${it.id}`, type: "renewal", severity: "watch", title: `${it.name} renews in ${d} days ($${it.costUsd}/year)`, detail: "Compare alternatives and negotiate before it renews.", confidence: "high", verify: "Ask the IT manager for current alternatives and prices." }); }
  }
  const f = forecast(now); if (f.overBudget) out.push({ id: "budget", type: "budget", severity: "act", title: `Projected $${f.projected} this month vs budget $${f.budget}`, detail: `So far $${f.soFar}. At this pace the month ends at ${f.pctOfBudget}% of budget.`, confidence: "medium", verify: "See which agent drives the spend and pause or retune it." });
  const daily = dailyLlm(now); if (daily.length >= 4) { const last = daily.at(-1)!, prior = daily.slice(0, -1), avg = prior.reduce((t, d) => t + d.usd, 0) / prior.length; if (last.usd > Math.max(2, avg * 2.5)) out.push({ id: `spike:${last.date}`, type: "spike", severity: "act", title: `Model spend spike on ${last.date}: $${last.usd} vs $${avg.toFixed(2)} daily average`, detail: "Look for a runaway loop, an unusually large input, or an agent running more often than planned.", confidence: "high", verify: "Check the audit log and usage for that day by agent." }); }
  return out.sort((a, b) => ({ act: 0, watch: 1, info: 2 }[a.severity] - { act: 0, watch: 1, info: 2 }[b.severity]) || (b.savingUsdPerMonth ?? 0) - (a.savingUsdPerMonth ?? 0));
}
export const catalogAge = () => loadCatalog().fetched;
