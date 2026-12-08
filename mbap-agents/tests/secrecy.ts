// House rule: no supplier is ever named or identified to anyone but the owner.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "mbap-secrecy-")); process.env.MBAP_DATA_DIR = dir;
for (const k of ["OPENROUTER_API_KEY", "ANTHROPIC_API_KEY", "MS_TENANT_ID", "INSTINCT_MAILBOX", "AGENT_MAILBOXES", "TWILIO_ACCOUNT_SID", "WHATSAPP_TOKEN"]) delete process.env[k];
Object.assign(process.env, { MAIL_DRY_RUN: "1", REPORT_TO: "mb@jeddahsicon.com", OWNER_MAILBOX: "mb@jeddahsicon.com", MAIL_SENDER: "rfq@mbapenergy.com", OWNER_WHATSAPP: "+971500000001" });

const w = (n: string, v: unknown) => writeFileSync(join(dir, `${n}.json`), JSON.stringify(v));
w("procurement", { n: {}, suppliers: [
  { id: "S-1", name: "Kilimanjaro Aviation Fuels Ltd", category: "depot_into_plane", country: "TZ", airports: ["HTKJ"], contactName: "Peter Mwangi", email: "ops@kafuels.co.tz", phone: "+255 700 111 222", status: "approved", notes: "", created: "2026-12-01" },
  { id: "S-2", name: "Total Aviation", category: "depot_into_plane", country: "KE", airports: ["HKJK"], email: "jkia.ops@gmail.com", status: "approved", notes: "", created: "2026-12-01" },
], contracts: [], quotes: [], negotiations: [], tasks: [], messages: [] });
w("sourcing", { n: 1, cases: [{ id: "SC-1", outreaches: [{ id: "O-1", name: "Zambezi Jet Supply", email: "sales@zambezijet.com", sentAt: "2026-12-01" }] }] });
w("logistics", { seq: 0, mseq: 0, pseq: 0, jobs: [{ refuellerContact: "Juma 0712 345 678" }], messages: [], alerts: [], parties: [{ id: "PT-1", icao: "HKJK", role: "refueller", name: "Nairobi Into-Plane Co", email: "dispatch@nipc.example" }, { id: "PT-2", icao: "HKJK", role: "handler", name: "Swiftline Handling", email: "ops@swiftline.example" }] });

const { withholdSuppliers, NAME_MASK, DETAIL_MASK } = await import("../src/core/supplierSecrecy.js");
const { sendMail } = await import("../src/core/mail.js");
const { sendSms } = await import("../src/core/twilio.js");
const { sendWhatsAppText } = await import("../src/core/whatsapp.js");
const { relayToClient, messagesSince } = await import("../src/core/instinctRelay.js");

// ---------------------------------------------------------------- what counts as identifying
const t = `Your fuel at HTKJ comes from Kilimanjaro Aviation Fuels Ltd (Kilimanjaro for short), contact Peter Mwangi on +255-700-111-222 or ops@kafuels.co.tz, see www.kafuels.co.tz. At HKJK it is Nairobi Into-Plane Co; ring Juma on +254 712 345 678. We also asked Zambezi Jet Supply. Total USD 12,000.`;
const r = withholdSuppliers(t, "ops@charter.example");
for (const bad of ["Kilimanjaro", "Peter Mwangi", "700-111-222", "kafuels", "Nairobi Into-Plane", "712 345 678", "Zambezi"]) assert.ok(!r.text.includes(bad), `${bad} leaked: ${r.text}`);
assert.ok(r.text.includes(NAME_MASK) && r.text.includes(DETAIL_MASK));
assert.match(r.text, /Total USD 12,000/, "our own wording stays (\"Total\" is not a supplier's distinctive name)");
assert.deepEqual(new Set(r.removed), new Set(["name", "phone number", "email address", "web or email domain"]));
// a handler is not a supplier; a public mail domain is not an identity
assert.match(withholdSuppliers("Swiftline Handling will meet you. Write to anyone@gmail.com.", "ops@charter.example").text, /Swiftline Handling.*anyone@gmail\.com/);
// nothing to remove: text comes back unchanged
assert.deepEqual(withholdSuppliers("Quotation Q-0001: 10,000 litres at HKJK.", "ops@charter.example"), { text: "Quotation Q-0001: 10,000 litres at HKJK.", removed: [] });

// ---------------------------------------------------------------- who may see what
assert.equal(withholdSuppliers(t, "MB@jeddahsicon.com").text, t, "the owner sees everything");
assert.equal(withholdSuppliers(t, "+971 50 000 0001").text, t, "on the owner's WhatsApp too");
const own = withholdSuppliers("Dear Kilimanjaro Aviation Fuels Ltd, please confirm. Zambezi Jet Supply quoted lower.", "fuel@kafuels.co.tz").text;
assert.match(own, /^Dear Kilimanjaro Aviation Fuels Ltd,/, "a supplier may read its own name");
assert.ok(!own.includes("Zambezi"), "never another supplier's");

// ---------------------------------------------------------------- every outbound path
const outbox = () => existsSync(join(dir, "outbox.jsonl")) ? readFileSync(join(dir, "outbox.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
await sendMail({ to: "ops@charter.example", subject: "Fuel at HTKJ via Kilimanjaro Aviation Fuels Ltd", body: t, gate: { audience: "client" }, kind: "care", ref: "Q-1" });
const toClient = outbox().find((m) => m.to === "ops@charter.example")!; assert.ok(toClient, "mail sent");
assert.ok(!/Kilimanjaro|kafuels|Zambezi|Nairobi Into-Plane/i.test(toClient.subject + toClient.body), "email to a client is clean");
await new Promise((res) => setTimeout(res, 50));
const alert = outbox().find((m) => m.to === "mb@jeddahsicon.com" && /^Withheld: supplier details/.test(m.subject)); assert.ok(alert, "the owner is told");
await sendMail({ to: "mb@jeddahsicon.com", subject: "Report", body: "Kilimanjaro Aviation Fuels Ltd quoted 0.91", gate: { audience: "owner" }, kind: "report", ref: "r" });
assert.ok(outbox().some((m) => m.subject === "Report" && m.body.includes("Kilimanjaro")), "mail to the owner is untouched");

await sendSms("+254799000000", t, { audience: "client" }); await sendWhatsAppText("+254799000000", t, { audience: "client" }); await sendWhatsAppText("+971500000001", t, { audience: "owner" });
const sms = readFileSync(join(dir, "twilio-outbox.jsonl"), "utf8"), wa = readFileSync(join(dir, "wa-outbox.jsonl"), "utf8").trim().split("\n");
assert.ok(!/Kilimanjaro|kafuels|Zambezi/.test(sms), "SMS clean"); assert.ok(!/Kilimanjaro|kafuels|Zambezi/.test(wa[0]), "WhatsApp to a client clean"); assert.match(wa[1], /Kilimanjaro/, "WhatsApp to the owner untouched");

await relayToClient({ kind: "info", quoteId: "Q-1", to: { email: "ops@charter.example" }, subject: "From Zambezi Jet Supply", body: t });
const m = messagesSince().at(-1)!; assert.ok(!/Kilimanjaro|kafuels|Zambezi|Nairobi Into-Plane|Peter Mwangi/.test(m.subject + m.body), "Instinct is never handed a supplier's identity");

console.log("secrecy: ok");
