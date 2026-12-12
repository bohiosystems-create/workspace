// Daily caps against a flood of fake requests (AI bills) and SMS pumping (SMS bills).
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-caps-"));
for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "OPENROUTER_API_KEY"]) delete process.env[k];
Object.assign(process.env, { REPORT_TO: "owner@mbap.example", DAILY_AI_REQUESTS: "3", DAILY_CLIENT_SMS: "2" });
const C = await import("../src/core/dailyCaps.js");
const t = new Date("2026-12-14T10:00:00Z");
assert.deepEqual([1, 2, 3, 4, 5].map(() => C.takeDaily("ai_request", t, "x@y.example")), [true, true, true, false, false], "three a day, then nothing");
assert.equal(C.usedToday("ai_request", t), 3);
assert.equal(C.takeDaily("ai_request", new Date("2026-12-15T00:00:01Z")), true, "a new day starts again");
await new Promise((r) => setTimeout(r, 50));
const audit = readFileSync(join(process.env.MBAP_DATA_DIR!, "audit.jsonl"), "utf8"); assert.match(audit, /daily_cap_reached/);
delete process.env.DAILY_AI_REQUESTS; assert.equal(C.capOf("ai_request"), 150); process.env.DAILY_AI_REQUESTS = "nonsense"; assert.equal(C.capOf("ai_request"), 150);
// the email intake stops reading once the cap is reached
process.env.DAILY_AI_REQUESTS = "0";
const { getSettings } = await import("../src/core/settings.js"); getSettings().quotes.enabled = true;
const QJ = await import("../src/core/quoteJobs.js"); let ran = 0;
assert.equal(await QJ.handleQuoteMail({ id: "m-flood-1", subject: "fuel", from: "flood@spam.example", body: "please quote 5000 litres at HKJK" }, "rfq@mbapenergy.com", (async () => { ran++; return { text: "{}" }; }) as any, t), "skipped");
assert.equal(ran, 0, "no AI call when the cap is reached");
// client SMS
const TW = await import("../src/core/twilio.js");
process.env.DAILY_CLIENT_SMS = "0";
assert.match(await TW.sendSms("+254700000001", "hello", { audience: "client" } as any).catch((e) => String(e)), /daily limit/);
// leftover from Instinct: its old mailbox is NOT one of our own addresses (it would pass the test-mode gate and the "self" filters)
process.env.INSTINCT_MAILBOX = "instinct@outside.example"; process.env.PRELAUNCH = "1";
const OG = await import("../src/core/outgate.js"); assert.equal(OG.isInternal("instinct@outside.example", "email"), false);
assert.match(String(OG.gateProblem({ audience: "owner" } as any, "instinct@outside.example", "email")), /test mode/, "test mode: nothing goes to it");
const IB = await import("../src/core/inbound.js"); assert.equal(IB.selfAddresses().has("instinct@outside.example"), false, "its mail is not ignored as ours");
delete process.env.INSTINCT_MAILBOX; delete process.env.PRELAUNCH;
console.log("daily caps ok");
