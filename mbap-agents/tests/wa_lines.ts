// WhatsApp: owner recognition, chunking, inbound parsing, who reaches the owner desk and who is handed to Instinct.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-lines-"));
Object.assign(process.env, { OWNER_WHATSAPP: "+971 50 123 4567, +39 333 111 2222" });
delete process.env.WHATSAPP_TOKEN;
delete process.env.WHATSAPP_TOKEN; delete process.env.WHATSAPP_PHONE_ID; delete process.env.ELEVENLABS_API_KEY; process.env.INSTINCT_API_KEY = "k".repeat(30);
const L = await import("../src/core/lines.js");
const wa = await import("../src/core/whatsapp.js");
const { handleWhatsApp } = await import("../src/core/inbound.js");
const { inboundSince } = await import("../src/core/instinctRelay.js");
const { agents } = await import("../src/agents/index.js");

assert.equal(L.isOwnerNumber("971501234567"), true); assert.equal(L.isOwnerNumber("+39-333-111-2222"), true); assert.equal(L.isOwnerNumber("971509999999"), false);
const saved = process.env.OWNER_WHATSAPP; process.env.OWNER_WHATSAPP = ""; assert.equal(L.isOwnerNumber("971501234567"), false, "no owner configured = nobody"); process.env.OWNER_WHATSAPP = saved;
assert.deepEqual(L.chunk("short"), ["short"]);
const long = Array.from({ length: 60 }, (_, i) => `Paragraph ${i} ` + "x".repeat(150)).join("\n\n"); const parts = L.chunk(long);
assert.ok(parts.length > 1 && parts.every((p) => p.length <= 3800) && parts.join("\n\n").replace(/\s+/g, " ") === long.replace(/\s+/g, " "), "chunks are lossless and under the limit");

const payload = { entry: [{ changes: [{ value: { metadata: { phone_number_id: "1001" }, messages: [{ from: "971501234567", id: "m1", type: "text", text: { body: "cash today?" } }, { from: "971501234567", id: "m2", type: "audio", audio: { id: "media9", mime_type: "audio/ogg" } }, { from: "1", id: "m3", type: "sticker" }] } }] }] };
const parsed = wa.parseInbound(payload); assert.equal(parsed.length, 2); assert.deepEqual([parsed[0].phoneId, parsed[0].text, parsed[1].mediaId], ["1001", "cash today?", "media9"]);

type Run = { agent: string; actor: string; message: string };
const runs: Run[] = []; const stub = (reply = "ok") => (async (agent: any, session: any, message: string) => { runs.push({ agent: agent.id, actor: session.actor.kind, message }); return { agent: agent.id, text: reply }; }) as any;
const sent = () => { try { return readFileSync(join(process.env.MBAP_DATA_DIR!, "wa-outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
let n = 0; const id = () => `wamid.${++n}`;
const OWNER = "971501234567", STRANGER = "971509999999";

// owner free text: the owner desk answers with internal powers, reply goes to the owner
await handleWhatsApp(OWNER, "how are we doing?", id(), { phoneId: "9999", run: stub("All fine.") });
assert.deepEqual(runs.at(-1), { agent: "owner-desk", actor: "internal", message: "how are we doing?" });
assert.deepEqual([sent().at(-1).to, sent().at(-1).text.body], [OWNER, "All fine."]);
// a stranger never reaches the owner desk: the message is handed to Instinct
const nRuns = runs.length, q0 = inboundSince().length;
await handleWhatsApp(STRANGER, "Hello, do you have a price list?", id(), { phoneId: "9999", run: stub() });
assert.equal(runs.length, nRuns, "no model run for a stranger");
assert.equal(inboundSince().length, q0 + 1, "queued for Instinct");
assert.equal(inboundSince().at(-1)!.from.replace(/\D/g, ""), STRANGER);
// opt-out is honoured and nothing more is queued afterwards
await handleWhatsApp(STRANGER, "STOP", id(), { phoneId: "9999", run: stub() }); assert.match(sent().at(-1).text.body, /stop messaging you/);
assert.equal((await import("../src/core/outreach.js")).isSuppressed("wa:" + STRANGER), true, "opt-out is recorded for outbound");
// owner texting STOP is just a message to the owner desk
await handleWhatsApp(OWNER, "stop the weekly digest", id(), { phoneId: "9999", run: stub("Done.") }); assert.equal(runs.at(-1)!.message, "stop the weekly digest");
// long replies are split into several messages
await handleWhatsApp(OWNER, "full report", id(), { phoneId: "9999", run: stub(long) }); assert.ok(sent().filter((m) => m.to === OWNER && m.text.body.startsWith("Paragraph")).length >= 2);
assert.equal(agents.length, 1);
console.log("wa_lines ok"); process.exit(0);