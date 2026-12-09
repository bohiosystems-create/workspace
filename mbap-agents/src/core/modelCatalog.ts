import { loadJson, saveJson } from "./persist.js";

/** Live model catalogue from OpenRouter (public endpoint, no key). Prices are USD per million tokens. */
export interface CatModel { id: string; name: string; ctx: number; inPerM: number; outPerM: number; tools: boolean; reasoning: boolean; created?: number }
interface Catalog { fetched: string; models: CatModel[] }
const BASE = () => process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1";
export const loadCatalog = (): Catalog => loadJson<Catalog>("model-catalog", { fetched: "", models: [] });

/** Anthropic-direct ids (LLM_PROVIDER=anthropic) priced from the published list. */
const DIRECT: Record<string, [number, number]> = { "claude-opus-5-5": [4, 20], "claude-sonnet-5-5": [2, 10], "claude-haiku-5-5": [0.1, 0.5], "claude-fable-5-2": [8, 40] };
export function priceOf(modelId: string): { inPerM: number; outPerM: number } | null {
  if (DIRECT[modelId]) return { inPerM: DIRECT[modelId][0], outPerM: DIRECT[modelId][1] };
  const m = loadCatalog().models.find((x) => x.id === modelId); return m ? { inPerM: m.inPerM, outPerM: m.outPerM } : null;
}
/** Estimate only when the provider did not report a cost. Cached input is billed at a discount we do not know exactly: treat it as full price (a safe over-estimate). */
export const estimateCost = (modelId: string, inTok: number, outTok: number): number | undefined => { const p = priceOf(modelId); return p ? +((inTok * p.inPerM + outTok * p.outPerM) / 1e6).toFixed(6) : undefined; };

export interface CatalogDiff { added: CatModel[]; removed: string[]; priceChanges: { id: string; was: [number, number]; now: [number, number]; pctIn: number; pctOut: number }[] }
export async function refreshCatalog(f: typeof fetch = fetch): Promise<CatalogDiff & { count: number }> {
  const res = await f(`${BASE()}/models`, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`model catalogue fetch failed (${res.status})`);
  const data = ((await res.json()) as { data?: any[] }).data ?? [];
  const models: CatModel[] = data.filter((m) => typeof m.id === "string" && !m.id.includes(":") && !m.id.startsWith("~")).map((m) => ({
    id: m.id, name: m.name ?? m.id, ctx: Number(m.context_length ?? 0), inPerM: +(Number(m.pricing?.prompt ?? 0) * 1e6).toFixed(4), outPerM: +(Number(m.pricing?.completion ?? 0) * 1e6).toFixed(4),
    tools: (m.supported_parameters ?? []).includes("tools"), reasoning: (m.supported_parameters ?? []).includes("reasoning"), created: m.created,
  })).filter((m) => Number.isFinite(m.inPerM) && Number.isFinite(m.outPerM));
  const prev = loadCatalog(), first = !prev.fetched, old = new Map(prev.models.map((m) => [m.id, m]));
  const diff: CatalogDiff = { added: first ? [] : models.filter((m) => !old.has(m.id)), removed: first ? [] : prev.models.filter((m) => !models.some((x) => x.id === m.id)).map((m) => m.id), priceChanges: [] };
  for (const m of models) { const o = old.get(m.id); if (!o) continue; const pi = o.inPerM ? 100 * (m.inPerM / o.inPerM - 1) : 0, po = o.outPerM ? 100 * (m.outPerM / o.outPerM - 1) : 0; if (Math.abs(pi) >= 10 || Math.abs(po) >= 10) diff.priceChanges.push({ id: m.id, was: [o.inPerM, o.outPerM], now: [m.inPerM, m.outPerM], pctIn: +pi.toFixed(1), pctOut: +po.toFixed(1) }); }
  saveJson("model-catalog", { fetched: new Date().toISOString(), models }); saveJson("model-catalog-last-diff", { at: new Date().toISOString(), ...diff });
  return { ...diff, count: models.length };
}

/** Cheaper models that meet the same hard requirements. Price comparison only: QUALITY MUST BE TESTED before any switch. */
export function alternatives(current: string, mix: { inShare: number }, o: { needTools?: boolean; needReasoning?: boolean; minCtx?: number; minSavingPct?: number; limit?: number } = {}) {
  const cat = loadCatalog().models, cur = cat.find((m) => m.id === current) ?? (priceOf(current) ? { id: current, ctx: 0, inPerM: priceOf(current)!.inPerM, outPerM: priceOf(current)!.outPerM, tools: true, reasoning: true, name: current } as CatModel : null);
  if (!cur) return [];
  const blend = (m: { inPerM: number; outPerM: number }) => m.inPerM * mix.inShare + m.outPerM * (1 - mix.inShare), base = blend(cur);
  return cat.filter((m) => m.id !== current && m.inPerM > 0 && m.outPerM > 0 && (o.needTools ?? true ? m.tools : true) && (!o.needReasoning || m.reasoning) && m.ctx >= (o.minCtx ?? 0) && (base - blend(m)) / base >= (o.minSavingPct ?? 0.3))
    .map((m) => ({ id: m.id, name: m.name, ctx: m.ctx, inPerM: m.inPerM, outPerM: m.outPerM, blendedPerM: +blend(m).toFixed(3), savingPct: +(100 * (1 - blend(m) / base)).toFixed(0) })).sort((a, b) => b.savingPct - a.savingPct).slice(0, o.limit ?? 5);
}

/** A model id as another system writes it ("claude-sonnet-5-5", "anthropic/claude-sonnet-5.5", "Claude Sonnet 5.5") priced from the catalogue or the direct list. */
export function priceFor(model: string): { id: string; inPerM: number; outPerM: number } | null {
  const m = model.trim(), low = m.toLowerCase().replace(/\s+/g, "-"), bare = low.replace(/^anthropic\//, "");
  for (const id of [m, low, `anthropic/${bare.replace(/-(\d+)-(\d+)$/, "-$1.$2")}`, bare.replace(/\.(\d+)$/, "-$1")]) { const p = priceOf(id); if (p) return { id, ...p }; }
  return null;
}
/** Keep the catalogue (OpenRouter's public price list) at most a day old: tellus prices token counts from it when a provider reports no cost. */
let lastTry = 0;
export async function modelPricesIfDue(now = Date.now(), f: typeof fetch = fetch): Promise<void> {
  const c = loadCatalog(); if (c.fetched && now - Date.parse(c.fetched) < 24 * 3600e3) return;
  if (now - lastTry < 3600e3) return; lastTry = now; await refreshCatalog(f);
}
