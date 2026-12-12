import { audit } from "./audit.js";
import { ctx } from "./context.js";
import { ROUTER_MODEL, AUTO_MODEL } from "./models.js";
import { recordUsage } from "./usage.js";
import type { AgentDef, Session } from "./types.js";

/**
 * OpenRouter chat-completions client with our own tool loop (so tool security, audit and per-run context work for any model).
 *  - Privacy: provider.data_collection = "deny" (only endpoints that don't store/train on prompts), require_parameters = true (no silent loss of tools).
 *    Set OR_ZDR=1 to restrict to zero-data-retention endpoints.
 *  - Model: ALWAYS openrouter/auto (OpenRouter's Auto Router picks). Enforced in post(): whatever model a caller names is replaced.
 *  - Web search: OpenRouter's server tool `openrouter:web_search` (beta), executed by OpenRouter for ANY model.
 *  - Prompt caching: explicit cache_control on the system prompt for Anthropic models.
 */
const BASE = () => process.env.OPENROUTER_BASE_URL ?? "https://openrouter.ai/api/v1";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
type Msg = { role: "system" | "user" | "assistant" | "tool"; content: unknown; tool_calls?: ToolCall[]; tool_call_id?: string; reasoning_details?: unknown };

export interface OrReply { text: string; model: string; stopReason: string; usage: { input: number; output: number; cacheRead: number }; costUsd?: number; searches?: number }

async function post(input: Record<string, unknown>): Promise<any> {
  const { models: _ignored, ...rest } = input; const body = { ...rest, model: AUTO_MODEL }; // the rule, enforced at the exit
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error("OPENROUTER_API_KEY is not set");
  const attempts = 4, base = Number(process.env.OR_RETRY_MS ?? 1000);
  for (let i = 0; ; i++) {
    const res = await fetch(`${BASE()}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "http-referer": process.env.OR_SITE_URL ?? "https://mbap.example", "x-title": process.env.OR_APP_NAME ?? "MBAP agents" },
      body: JSON.stringify(body),
    });
    const raw = await res.text();
    let j: any; try { j = JSON.parse(raw); } catch { j = null; }
    const code = res.status !== 200 ? res.status : j?.error?.code;
    const retryable = code === 429 || code === 408 || (typeof code === "number" && code >= 500);
    if (retryable && i < attempts - 1) { await sleep(base * 2 ** i); continue; }
    if (!res.ok || !j || j.error) throw new Error(`OpenRouter ${res.status}: ${(j?.error?.message ?? raw).toString().slice(0, 300)}`);
    return j;
  }
}

const textOf = (c: unknown): string => typeof c === "string" ? c : Array.isArray(c) ? c.map((p: any) => (typeof p === "string" ? p : p?.text ?? "")).join("") : "";
const effortOf = (e: string) => (e === "xhigh" || e === "max" ? "high" : e);
const toolText = (r: unknown): string => {
  const t = typeof r === "string" ? r : Array.isArray(r) ? r.map((b: any) => (b?.type === "text" ? b.text : JSON.stringify(b))).join("\n") : JSON.stringify(r);
  return t.length > 30_000 ? t.slice(0, 30_000) + "\n[truncated]" : t;
};

export function providerPrefs() {
  return { data_collection: "deny", require_parameters: true, ...(process.env.OR_ZDR === "1" ? { zdr: true } : {}) };
}
/** Rule: OpenRouter chooses the model, always. No pinned model, no fallback list. */
export function modelFields(_model?: string) { return { model: AUTO_MODEL }; }

export async function runOpenRouter(agent: AgentDef, system: string, history: Session["history"], userMessage: string): Promise<OrReply> {
  const tools: unknown[] = agent.tools.map((t) => ({ type: "function", function: { name: t.name, description: (t as any).description ?? "", parameters: (t as any).input_schema } }));
  if (agent.webSearch) { const n = agent.webSearchUses ?? 5; tools.push({ type: "openrouter:web_search", parameters: { max_results: 5, max_total_results: n * 5 } }); }
  const sys: Msg = { role: "system", content: agent.model.startsWith("anthropic/") ? [{ type: "text", text: system, cache_control: { type: "ephemeral" } }] : system };
  const messages: Msg[] = [sys, ...history, { role: "user", content: userMessage }];
  const u = { input: 0, output: 0, cacheRead: 0 }; let cost = 0, searches = 0, served = agent.model, priced = true;

  for (let step = 0; step < 12; step++) {
    const r = await post({
      ...modelFields(agent.model), messages, tools: tools.length ? tools : undefined, tool_choice: tools.length ? "auto" : undefined,
      max_tokens: agent.customerFacing ? 6000 : 16000, reasoning: { effort: effortOf(agent.effort) }, provider: providerPrefs(),
    });
    const ch = r.choices?.[0]; if (!ch?.message) throw new Error("OpenRouter returned no message");
    served = r.model ?? served;
    u.input += r.usage?.prompt_tokens ?? 0; u.output += r.usage?.completion_tokens ?? 0; u.cacheRead += r.usage?.prompt_tokens_details?.cached_tokens ?? 0; if (typeof r.usage?.cost === "number") cost += r.usage.cost; else priced = false; searches += r.usage?.server_tool_use_details?.web_search_requests ?? 0;
    const m = ch.message, calls: ToolCall[] = m.tool_calls ?? [];
    if (!calls.length) {
      const fin = ch.finish_reason;
      return { text: textOf(m.content).trim(), model: served, usage: u, costUsd: priced ? cost : undefined, searches, stopReason: fin === "content_filter" ? "refusal" : fin === "length" ? "max_tokens" : "end_turn" };
    }
    messages.push({ role: "assistant", content: m.content ?? null, tool_calls: calls, ...(m.reasoning_details ? { reasoning_details: m.reasoning_details } : {}) });
    const results = await Promise.all(calls.map(async (c): Promise<Msg> => {
      const tool = agent.tools.find((t) => t.name === c.function.name);
      let out: string;
      if (!tool) out = `Error: unknown tool ${c.function.name}`;
      else {
        try {
          const args = tool.parse(c.function.arguments ? JSON.parse(c.function.arguments) : {});
          out = toolText(await tool.run(args));
        } catch (e) { out = `Error: ${String((e as Error).message ?? e).slice(0, 500)}`; }
        audit({ type: "tool_call", tool: c.function.name, agent: agent.id, actor: ctx()?.session.actor.kind, error: out.startsWith("Error:") || undefined });
      }
      return { role: "tool", tool_call_id: c.id, content: out };
    }));
    messages.push(...results);
  }
  return { text: "I could not finish this within the step limit. A colleague will follow up.", model: served, usage: u, costUsd: priced ? cost : undefined, searches, stopReason: "max_iterations" };
}

export async function routeWithOpenRouter(menu: string, message: string): Promise<string> {
  const r = await post({ ...modelFields(ROUTER_MODEL()), max_tokens: 300, reasoning: { effort: "low" }, provider: providerPrefs(),
    messages: [{ role: "system", content: `Route the inbound message to exactly one agent. Reply with ONLY the agent id.\n${menu}` }, { role: "user", content: message }] });
  recordUsage({ type: "llm", agent: "router", model: r.model ?? ROUTER_MODEL(), qty: 1, costUsd: typeof r.usage?.cost === "number" ? r.usage.cost : undefined, inTok: r.usage?.prompt_tokens, outTok: r.usage?.completion_tokens });
  return textOf(r.choices?.[0]?.message?.content).trim();
}

/** One plain completion (no tools). The model argument is only a label: OpenRouter's Auto Router picks the model, and the one it used is returned. */
export async function askModel(model: string, prompt: string, o: { agent: string; maxTokens?: number; /** searches the web (OpenRouter server tool), at most this many searches */ webSearch?: number }): Promise<{ text: string; model: string; citations: { url: string; title?: string }[]; costUsd?: number }> {
  const r = await post({ model, max_tokens: o.maxTokens ?? 1500, provider: providerPrefs(), ...(o.webSearch ? { tools: [{ type: "openrouter:web_search", parameters: { max_results: 5, max_total_results: o.webSearch * 5 } }] } : {}), messages: [{ role: "system", content: "You are a helpful assistant. Answer the user's question directly and concisely." }, { role: "user", content: prompt }] });
  const m = r.choices?.[0]?.message; if (!m) throw new Error("OpenRouter returned no message");
  const cites: { url: string; title?: string }[] = [];
  for (const a of m.annotations ?? []) if (a?.type === "url_citation" && (a.url_citation?.url ?? a.url)) cites.push({ url: a.url_citation?.url ?? a.url, title: a.url_citation?.title });
  for (const u of r.citations ?? []) if (typeof u === "string") cites.push({ url: u });
  const cost = typeof r.usage?.cost === "number" ? r.usage.cost : undefined;
  recordUsage({ type: "llm", agent: o.agent, model: r.model ?? model, qty: 1, costUsd: cost, inTok: r.usage?.prompt_tokens, outTok: r.usage?.completion_tokens, searches: r.usage?.server_tool_use?.web_search_requests });
  return { text: textOf(m.content).trim(), model: r.model ?? model, citations: cites, costUsd: cost };
}
