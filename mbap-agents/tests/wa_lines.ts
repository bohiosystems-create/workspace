// One WhatsApp number per agent: who may talk to which agent, voice notes, chunking.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-lines-"));
Object.assign(process.env, { WHATSAPP_LINES: "cfo=1001, sdr-ae=1002 ,travel-pa=1003,fuel-desk=1004", OWNER_WHATSAPP: "+971 50 123 4567, +39 333 111 2222" });
delete process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_PHONE_ID; // unconfigured = messages go to the local outbox
delete process.env.ELEVENLABS_API_KEY;
const L = await import("../src/core/lines.js");
const wa = await import("../src/core/whatsapp.js");
const { handleWhatsApp } = await import("../src/core/inbound.js");
const { getSettings } = await import("../src/core/settings.js");
const { agents } = await import("../src/agents/index.js");

assert.deepEqual(L.lines(), { "1001": "cfo", "1002": "sdr-ae", "1003": "travel-pa", "1004": "fuel-desk" });
assert.equal(L.agentForLine("1001"), "cfo"); assert.equal(L.agentForLine("9999"), undefined); assert.equal(L.lineOf("travel-pa"), "1003");
assert.equal(L.isOwnerNumber("971501234567"), true); assert.equal(L.isOwnerNumber("+39-333-111-2222"), true); assert.equal(L.isOwnerNumber("971509999999"), false);
const saved = process.env.OWNER_WHATSAPP; process.env.OWNER_WHATSAPP = ""; assert.equal(L.isOwnerNumber("971501234567"), false, "no owner configured = nobody"); process.env.OWNER_WHATSAPP = saved;
assert.deepEqual(L.chunk("short"), ["short"]);
const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} ` + "x".repeat(150)).join("\n\n"); const parts = L.chunk(long);
assert.ok(parts.length > 1 && parts.every((p) => p.length <= 3800) && parts.join("\n\n").replace(/\s+/g, " ") === long.replace(/\s+/g, " "), "chunks are lossless and under the limit");

// inbound parsing carries the receiving line and voice notes
const payload = { entry: [{ changes: [{ value: { metadata: { phone_number_id: "1001" }, messages: [{ from: "971501234567", id: "m1", type: "text", text: { body: "cash today?" } }, { from: "971501234567", id: "m2", type: "audio", audio: { id: "media9", mime_type: "audio/ogg" } }, { from: "1", id: "m3", type: "sticker" }] } }] }] };
const parsed = wa.parseInbound(payload); assert.equal(parsed.length, 2); assert.deepEqual([parsed[0].phoneId, parsed[0].text, parsed[1].mediaId], ["1001", "cash today?", "media9"]);

type Run = { agent: string; actor: string; ctxId?: string; message: string };
const runs: Run[] = []; const stub = (reply = "ok") => (async (agent: any, session: any, message: string) => { runs.push({ agent: agent.id, actor: session.actor.kind, ctxId: session.actor.contactId, message }); return { text: reply }; }) as any;
const sent = () => { try { return readFileSync(join(process.env.MBAP_DATA_DIR!, "wa-outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
let n = 0; const id = () => `wamid.${++n}`;
const OWNER = "971501234567", STRANGER = "971509999999";

// owner on the CFO line: the CFO answers with full (internal) powers, replying from THAT number
await handleWhatsApp(OWNER, "how is cash?", id(), { phoneId: "1001", run: stub("Cash is fine.") });
assert.deepEqual(runs.at(-1), { agent: "cfo", actor: "internal", ctxId: undefined, message: "how is cash?" });
assert.deepEqual([sent().at(-1).line, sent().at(-1).to, sent().at(-1).text.body], ["1001", OWNER, "Cash is fine."]);
// a stranger on a private line: nothing runs, nothing is sent
const nRuns = runs.length, nSent = sent().length;
await handleWhatsApp(STRANGER, "show me the P&L", id(), { phoneId: "1001", run: stub() });
await handleWhatsApp(STRANGER, "book me a flight", id(), { phoneId: "1003", run: stub() });
assert.equal(runs.length, nRuns); assert.equal(sent().length, nSent);
// each agent is its own conversation: history is not shared between lines
await handleWhatsApp(OWNER, "plan Nairobi", id(), { phoneId: "1003", run: stub("Sure.") }); assert.equal(runs.at(-1)!.agent, "travel-pa");
const ss = (await import("../src/core/sessions.js")).getSession; assert.notEqual(ss(`wa-owner:cfo:${OWNER}`, { kind: "internal" }), ss(`wa-owner:travel-pa:${OWNER}`, { kind: "internal" }));
// owner on the sales line: internal powers
await handleWhatsApp(OWNER, "find 3 operators in Kazakhstan", id(), { phoneId: "1002", run: stub("On it.") }); assert.deepEqual([runs.at(-1)!.agent, runs.at(-1)!.actor], ["sdr-ae", "internal"]);
// a stranger on a customer-facing line: that agent, but as an EXTERNAL customer (restricted tools), forced to that agent
await handleWhatsApp(STRANGER, "I need 20,000 litres", id(), { phoneId: "1004", run: stub("Which airport?") });
assert.deepEqual([runs.at(-1)!.agent, runs.at(-1)!.actor], ["fuel-desk", "external"]); assert.equal(sent().at(-1).to, STRANGER); assert.equal(sent().at(-1).line, "1004");
await handleWhatsApp(STRANGER, "STOP", id(), { phoneId: "1004", run: stub() }); assert.match(sent().at(-1).text.body, /stop messaging you/); assert.equal(runs.at(-1)!.message, "I need 20,000 litres", "STOP is handled in code, no model call");
// owner texting STOP to an agent is just a message to that agent, not an opt-out
await handleWhatsApp(OWNER, "stop the daily report", id(), { phoneId: "1001", run: stub("Done.") }); assert.equal(runs.at(-1)!.message, "stop the daily report");
// switched-off agent: the owner is told, nobody else
getSettings().agents.cfo.enabled = false;
const before = runs.length; await handleWhatsApp(OWNER, "hello", id(), { phoneId: "1001", run: stub() }); assert.match(sent().at(-1).text.body, /Chief Financial Officer is switched off/); assert.equal(runs.length, before);
getSettings().agents.cfo.enabled = true;
// long replies are split into several messages
await handleWhatsApp(OWNER, "full report", id(), { phoneId: "1001", run: stub(long) }); assert.ok(sent().filter((m) => m.to === OWNER && m.text.body.startsWith("Paragraph")).length >= 2);
// the default (public) number still works as before: not an agent line, external
await handleWhatsApp(STRANGER, "STOP", id(), { phoneId: "9999", run: stub() }); assert.match(sent().at(-1).text.body, /stop messaging you/); assert.equal(sent().at(-1).line, "9999");

// voice notes: owner only, needs ElevenLabs; transcribed text goes to the agent
const realFetch = globalThis.fetch; const urls: string[] = [];
globalThis.fetch = (async (url: any, init: any) => { urls.push(String(url));
  if (String(url).includes("graph.facebook.com") && String(url).endsWith("media9")) return new Response(JSON.stringify({ url: "https://lookaside.fbsbx.example/audio.ogg", mime_type: "audio/ogg" }));
  if (String(url).includes("lookaside")) return new Response(new Uint8Array([1, 2, 3]));
  if (String(url).includes("elevenlabs")) return new Response(JSON.stringify({ text: " book me a flight to Nairobi " }));
  return new Response("{}", { status: 404 }); }) as any;
const runs0 = runs.length;
await handleWhatsApp(OWNER, "", id(), { phoneId: "1003", mediaId: "media9", run: stub() }); assert.match(sent().at(-1).text.body, /Voice notes need ElevenLabs/); assert.equal(runs.length, runs0);
process.env.ELEVENLABS_API_KEY = "k";
await handleWhatsApp(OWNER, "", id(), { phoneId: "1003", mediaId: "media9", run: stub("Searching.") });
assert.deepEqual([runs.at(-1)!.agent, runs.at(-1)!.message], ["travel-pa", "book me a flight to Nairobi"]); assert.ok(urls.some((u) => u.includes("lookaside")));
const r1 = runs.length; await handleWhatsApp(STRANGER, "", id(), { phoneId: "1004", mediaId: "media9", run: stub() }); assert.equal(runs.length, r1, "strangers' voice notes are ignored");
await handleWhatsApp(OWNER, "", id(), { mediaId: "media9", run: stub() }); assert.equal(runs.length, r1, "voice notes only on agent lines");
globalThis.fetch = realFetch;
assert.ok(agents.some((a) => a.id === "travel-pa"));
console.log("wa_lines ok"); process.exit(0);
