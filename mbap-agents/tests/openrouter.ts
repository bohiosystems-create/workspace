// OpenRouter provider: request shape, privacy prefs, tool loop, error handling (mocked endpoint, no network).
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-or-"));
process.env.OPENROUTER_API_KEY = "or-key"; process.env.OR_RETRY_MS = "1";
delete process.env.LLM_PROVIDER;
const { betaZodTool } = await import("@anthropic-ai/sdk/helpers/beta/zod");
const { z } = await import("zod");
const { runAgent, route } = await import("../src/core/agent.js");
const { agents } = await import("../src/agents/index.js");
const { ctx } = await import("../src/core/context.js");
const { provider, DEFAULT_MODEL, llmConfigured } = await import("../src/core/models.js");

assert.equal(provider(), "openrouter"); assert.equal(DEFAULT_MODEL(), "openrouter/auto", "OpenRouter picks the model it finds best"); assert.equal(llmConfigured(), true);
assert.ok(agents.every((a) => a.model === "openrouter/auto"), "agents default to the Auto Router");
process.env.OR_AUTO = "0"; process.env.MODEL_FAST = "anthropic/claude-opus-5.5"; process.env.MODEL_ROUTER = "x/y"; { const M = await import("../src/core/models.js"); assert.deepEqual([M.DEFAULT_MODEL(), M.FAST_MODEL(), M.ROUTER_MODEL()], ["openrouter/auto", "openrouter/auto", "openrouter/auto"], "the rule: OpenRouter ALWAYS chooses; no setting pins a model"); } delete process.env.OR_AUTO; delete process.env.MODEL_FAST; delete process.env.MODEL_ROUTER;

const seenActor: (string | undefined)[] = [];
const add = betaZodTool({ name: "add", description: "Add two numbers", inputSchema: z.object({ a: z.number(), b: z.number() }), run: async ({ a, b }) => { seenActor.push(ctx()?.session.actor.kind); return String(a + b); } });
const mcpLike = betaZodTool({ name: "blocks", description: "returns content blocks", inputSchema: z.object({}), run: async () => [{ type: "text", text: "block-one" }, { type: "text", text: "block-two" }] as any });
const agent = { ...agents[0], id: "sdr-ae" as const, model: "anthropic/claude-opus-5.5", effort: "xhigh" as const, tools: [add, mcpLike], webSearch: true, webSearchUses: 4, customerFacing: false };
const session = () => ({ id: "s", actor: { kind: "internal" as const }, history: [] as any[] });

type Req = { url: string; headers: any; body: any };
const reqs: Req[] = [];
let script: ((r: Req, n: number) => Response)[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: any, init: any) => { const r = { url: String(url), headers: init.headers, body: JSON.parse(init.body) }; reqs.push(r); return script[Math.min(reqs.length - 1, script.length - 1)](r, reqs.length); }) as any;
const ok = (message: any, extra: any = {}) => new Response(JSON.stringify({ model: "anthropic/claude-opus-5.5", choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 60 }, cost: 0.0123 }, ...extra }), { status: 200 });
const call = (id: string, name: string, args: string) => ({ id, type: "function", function: { name, arguments: args } });

// 1. tool loop: parallel calls, one with invalid JSON, one unknown tool; then the final answer
script = [
  () => ok({ role: "assistant", content: null, tool_calls: [call("c1", "add", '{"a":2,"b":3}'), call("c2", "add", "{not json"), call("c3", "nope", "{}"), call("c4", "blocks", "{}")], reasoning_details: [{ type: "reasoning.text", text: "r" }] }),
  () => ok({ role: "assistant", content: "The sum is 5." }),
];
let r = await runAgent(agent as any, session(), "what is 2+3?");
assert.equal(r.text, "The sum is 5."); assert.equal(r.stopReason, "end_turn");
assert.equal(reqs.length, 2);
const q1 = reqs[0];
assert.equal(q1.url, "https://openrouter.ai/api/v1/chat/completions");
assert.equal(q1.headers.authorization, "Bearer or-key");
assert.equal(q1.body.model, "openrouter/auto", "the agent named a model, OpenRouter still chooses"); assert.equal(q1.body.models, undefined);
assert.deepEqual(q1.body.provider, { data_collection: "deny", require_parameters: true });
assert.deepEqual(q1.body.reasoning, { effort: "high" });                                  // xhigh is mapped to what OpenRouter accepts
assert.equal(q1.body.tool_choice, "auto"); assert.equal(q1.body.max_tokens, 16000);
const fn = q1.body.tools.find((t: any) => t.function?.name === "add");
assert.equal(fn.type, "function"); assert.equal(fn.function.description, "Add two numbers"); assert.deepEqual(Object.keys(fn.function.parameters.properties).sort(), ["a", "b"]);
const ws = q1.body.tools.find((t: any) => t.type === "openrouter:web_search");
assert.deepEqual(ws.parameters, { max_results: 5, max_total_results: 20 });
assert.equal(q1.body.messages[0].role, "system"); assert.equal(q1.body.messages[0].content[0].cache_control.type, "ephemeral"); assert.ok(q1.body.messages[0].content[0].text.includes("MBAP"));
const q2 = reqs[1].body.messages;
const asst = q2.find((m: any) => m.role === "assistant");
assert.equal(asst.tool_calls.length, 4); assert.deepEqual(asst.reasoning_details, [{ type: "reasoning.text", text: "r" }]);
const tm = Object.fromEntries(q2.filter((m: any) => m.role === "tool").map((m: any) => [m.tool_call_id, m.content]));
assert.equal(tm.c1, "5"); assert.match(tm.c2, /^Error:/); assert.match(tm.c3, /unknown tool nope/); assert.equal(tm.c4, "block-one\nblock-two");
assert.deepEqual(seenActor, ["internal"], "tools run inside the run context (security decisions see who is talking)");
assert.equal(r.usage.input, 200); assert.equal(r.usage.cacheRead, 120);

// 2. bad tool arguments are validated by the tool's schema (zod) and reported to the model, not executed
reqs.length = 0; seenActor.length = 0;
script = [() => ok({ role: "assistant", content: null, tool_calls: [call("x", "add", '{"a":"two","b":3}')] }), () => ok({ role: "assistant", content: "done" })];
await runAgent(agent as any, session(), "bad args");
assert.match(reqs[1].body.messages.find((m: any) => m.role === "tool").content, /^Error:/); assert.equal(seenActor.length, 0);

// 3. retries on 429 / 5xx, gives up with a clear error on 4xx
reqs.length = 0;
script = [() => new Response(JSON.stringify({ error: { message: "rate limited" } }), { status: 429 }), () => new Response("upstream", { status: 502 }), () => ok({ role: "assistant", content: "recovered" })];
assert.equal((await runAgent(agent as any, session(), "hi")).text, "recovered"); assert.equal(reqs.length, 3);
reqs.length = 0; script = [() => new Response(JSON.stringify({ error: { message: "No endpoints found that support tools" } }), { status: 404 })];
await assert.rejects(runAgent(agent as any, session(), "hi"), /OpenRouter 404: No endpoints found/);
assert.equal(reqs.length, 1, "no retry on client errors");
reqs.length = 0; script = [() => new Response(JSON.stringify({ error: { code: 503, message: "provider down" } }), { status: 200 }), () => ok({ role: "assistant", content: "ok again" })];
assert.equal((await runAgent(agent as any, session(), "hi")).text, "ok again");

// 4. a named model and a fallback list are both replaced by the Auto Router (the rule); zero-data-retention is opt-in via env; no web search tool unless the agent asks for it
process.env.OR_FALLBACKS = "google/gemini-4-carbon, openai/gpt-6.2-sol-pro"; process.env.OR_ZDR = "1";
reqs.length = 0; script = [() => ok({ role: "assistant", content: "hi" })];
await runAgent({ ...agent, webSearch: false, model: "google/gemini-4-hydrogen", customerFacing: true } as any, session(), "hello");
const b = reqs[0].body;
assert.equal(b.model, "openrouter/auto", "a pinned model is never sent"); assert.equal(b.models, undefined, "no fallback list");
assert.deepEqual(b.provider, { data_collection: "deny", require_parameters: true, zdr: true });
assert.ok(!b.tools.some((t: any) => t.type === "openrouter:web_search")); assert.equal(typeof b.messages[0].content, "string", "cache_control only for Anthropic models"); assert.equal(b.max_tokens, 6000);
delete process.env.OR_FALLBACKS; delete process.env.OR_ZDR;

// 5. step limit, length and content-filter stops
reqs.length = 0; script = [() => ok({ role: "assistant", content: null, tool_calls: [call("l", "add", '{"a":1,"b":1}')] })];
r = await runAgent(agent as any, session(), "loop"); assert.equal(r.stopReason, "max_iterations"); assert.equal(reqs.length, 12);
script = [() => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "cut" }, finish_reason: "length" }], usage: {} }), { status: 200 })];
assert.equal((await runAgent(agent as any, session(), "long")).stopReason, "max_tokens");
script = [() => new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: "" }, finish_reason: "content_filter" }], usage: {} }), { status: 200 })];
assert.match((await runAgent(agent as any, session(), "x")).text, /can't help with that here/);

// 6. with a single agent the router needs no model call
reqs.length = 0; assert.equal((await route(agents, "I need 20,000 litres tomorrow")).id, "owner-desk"); assert.equal(reqs.length, 0);
globalThis.fetch = realFetch;
console.log("openrouter ok"); process.exit(0);
