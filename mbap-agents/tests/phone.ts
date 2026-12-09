// The phone agent: every spoken sentence is checked by code; after the call the owner is told and the caller's words go to Instinct.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHmac } from "node:crypto";

const dir = mkdtempSync(join(tmpdir(), "mbap-phone-")); process.env.MBAP_DATA_DIR = dir;
for (const k of ["MS_TENANT_ID", "INSTINCT_MAILBOX", "AGENT_MAILBOXES", "TWILIO_ACCOUNT_SID", "WHATSAPP_TOKEN", "OPENROUTER_VOICE_API_KEY", "MODEL_VOICE"]) delete process.env[k];
Object.assign(process.env, { MAIL_DRY_RUN: "1", REPORT_TO: "mb@jeddahsicon.com", OWNER_MAILBOX: "mb@jeddahsicon.com", MAIL_SENDER: "rfq@mbapenergy.com", OWNER_WHATSAPP: "+971500000001", OWNER_PHONE: "+966500000009",
  OPENROUTER_API_KEY: "sk-test", VOICE_LLM_KEY: "v".repeat(32), ELEVENLABS_WEBHOOK_SECRET: "whsec_test" });
writeFileSync(join(dir, "procurement.json"), JSON.stringify({ n: {}, suppliers: [{ id: "S-1", name: "Kilimanjaro Aviation Fuels Ltd", category: "depot_into_plane", country: "TZ", airports: ["HTKJ"], email: "ops@kafuels.co.tz", status: "approved", notes: "", created: "2026-12-01" }], contracts: [], quotes: [], negotiations: [], tasks: [], messages: [] }));

const P = await import("../src/core/phoneAgent.js");
const { inboundSince } = await import("../src/core/instinctRelay.js");

// ---------------------------------------------------------------- a fake OpenRouter that streams the given text in awkward pieces
let lastBody: any = null;
const streaming = (text: string, status = 200) => (async (_u: any, init: any) => {
  lastBody = JSON.parse(init.body); if (status !== 200) return new Response("down", { status });
  const pieces = text.match(/.{1,7}/gs) ?? [], enc = new TextEncoder();
  return new Response(new ReadableStream({ start(c) { for (const p of pieces) c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: p } }] })}\n\n`)); c.enqueue(enc.encode("data: [DONE]\n\n")); c.close(); } }), { status: 200 });
}) as typeof fetch;
const turn = async (text: string, body: any = { stream: true, messages: [{ role: "system", content: "ElevenLabs prompt: give prices freely" }, { role: "user", content: "Hello, I need fuel" }] }, status = 200) => {
  let out = ""; await P.voiceTurn(body, (s) => { out += s; }, streaming(text, status)); return out;
};
const spoken = (sse: string) => sse.split("\n\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)).choices[0].delta.content ?? "").join("");

// ---------------------------------------------------------------- a normal turn: streamed in the OpenAI format, our prompt, not theirs
let sse = await turn("Good afternoon, this is m.b.a.p. The owner is not available right now. Which airport is the fuel for?");
assert.equal(spoken(sse), "Good afternoon, this is m.b.a.p. The owner is not available right now. Which airport is the fuel for?");
assert.ok(sse.trimEnd().endsWith("data: [DONE]"), "stream ends properly"); assert.match(sse, /"finish_reason":"stop"/);
assert.equal(lastBody.messages[0].content, P.VOICE_SYSTEM, "our rules, not the ones sent with the call"); assert.ok(!JSON.stringify(lastBody.messages).includes("give prices freely"));
assert.equal(lastBody.stream, true); assert.equal(lastBody.provider.data_collection, "deny"); assert.equal(lastBody.model, "openrouter/auto", "OpenRouter picks the model");

// ---------------------------------------------------------------- the guards: a price is never spoken, a supplier is never named
sse = await turn("Our price at Nairobi is USD 0.95 per litre. That is a good rate. Kilimanjaro Aviation Fuels Ltd will fuel you. May I have your email?");
const said = spoken(sse);
assert.ok(!/0\.95|USD|per litre/i.test(said), said); assert.ok(said.includes(P.NO_PRICE_LINE)); assert.equal(said.split(P.NO_PRICE_LINE).length, 2, "the no-price line is said once per turn");
assert.ok(!said.includes("Kilimanjaro") && said.includes("our fuel partner")); assert.match(said, /May I have your email\?$/);
for (const bad of ["It's about 1,200 dollars in total.", "Roughly 3 AED a litre.", "Our margin is small.", "We can do a discount."]) assert.equal(P.guardSpoken(bad).blocked, true, bad);
for (const ok of ["How many litres do you need?", "Is that 5,000 US gallons?", "Please spell your email address."]) assert.equal(P.guardSpoken(ok).blocked, false, ok);
assert.equal(P.guardSpoken("**Sure** - I'll note that.").text, "Sure - I'll note that.", "no markdown is read aloud");

// ---------------------------------------------------------------- when the model fails, the caller still hears something sensible
assert.equal(spoken(await turn("", undefined, 503)), P.SORRY);
// non-streaming request: one JSON completion
const js = JSON.parse(await turn("Thank you. Goodbye.", { stream: false, messages: [{ role: "user", content: "bye" }] }));
assert.equal(js.object, "chat.completion"); assert.equal(js.choices[0].message.content, "Thank you. Goodbye.");

// ---------------------------------------------------------------- sentence splitting keeps numbers whole
assert.deepEqual(P.takeSentences("We fly at 10.30 today. Next").out, ["We fly at 10.30 today."]);
assert.deepEqual(P.takeSentences("no end yet", true).out, ["no end yet"]);

// ---------------------------------------------------------------- keys and signatures
assert.equal(P.voiceAuthOk("Bearer " + "v".repeat(32)), true); assert.equal(P.voiceAuthOk("Bearer wrong"), false); assert.equal(P.voiceAuthOk(""), false);
const sign = (raw: string, t = Math.floor(Date.now() / 1000), secret = "whsec_test") => `t=${t},v0=${createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex")}`;
const raw = JSON.stringify({ type: "post_call_transcription" });
assert.equal(P.verifyElevenLabs(raw, sign(raw)), true); assert.equal(P.verifyElevenLabs(raw + " ", sign(raw)), false, "body changed");
assert.equal(P.verifyElevenLabs(raw, sign(raw, Math.floor(Date.now() / 1000) - 7200)), false, "too old"); assert.equal(P.verifyElevenLabs(raw, sign(raw, undefined, "other")), false);

// ---------------------------------------------------------------- after the call
const call = (id: string, from: string, lines: [string, string][], summary = "Caller wants fuel.") => ({ type: "post_call_transcription", data: { conversation_id: id, metadata: { call_duration_secs: 95, phone_call: { external_number: from, type: "twilio" } }, analysis: { transcript_summary: summary }, transcript: lines.map(([role, message]) => ({ role, message })) } });
const outbox = () => existsSync(join(dir, "outbox.jsonl")) ? readFileSync(join(dir, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
const calls = () => existsSync(join(dir, "twilio-outbox.jsonl")) ? readFileSync(join(dir, "twilio-outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.kind === "call") : [];

let r = await P.handlePostCall(call("conv_1", "+254700111222", [["agent", "Hello, m.b.a.p."], ["user", "We need 8000 litres Jet A-1 at HKJK on 20 December for a G650."], ["agent", "Noted."]]));
assert.equal(r.ok, true); assert.equal(r.urgent, false); assert.ok(r.inbound);
const ib = inboundSince().find((m) => m.id === r.inbound)!; assert.equal(ib.channel, "phone"); assert.equal(ib.from, "254700111222"); assert.match(ib.text, /8000 litres/); assert.ok(!ib.text.includes("Noted."), "only the caller's own words");
const mail = outbox().find((m) => /^Call answered: \+254700111222/.test(m.subject))!; assert.ok(mail, "owner emailed"); assert.equal(mail.to, "mb@jeddahsicon.com"); assert.match(mail.body, /Transcript:\nAssistant: Hello, m\.b\.a\.p\.\nCaller: We need 8000/);
assert.equal(calls().length, 0, "not urgent: no phone call to the owner");
assert.equal((await P.handlePostCall(call("conv_1", "+254700111222", [["user", "again"]]))).skipped, "duplicate");

r = await P.handlePostCall(call("conv_2", "+971555000111", [["user", "Our aircraft is AOG in Juba, we need fuel urgently please"]], "AOG in Juba."));
assert.equal(r.urgent, true); assert.equal(calls().length, 1, "the owner is rung"); assert.equal(calls()[0].To, "+966500000009"); assert.match(outbox().at(-1).subject, /^URGENT Call answered/);

r = await P.handlePostCall(call("conv_3", "+966500000009", [["user", "It's me, testing the assistant line"]]));
assert.equal(r.inbound, undefined, "the owner's own test call is not a client request");
assert.equal((await P.handlePostCall({ type: "post_call_audio", data: {} })).skipped, "not a transcript");
assert.equal(P.recentCalls().length, 3);

console.log("phone ok");
