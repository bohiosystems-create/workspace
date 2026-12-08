import "./isolate.js";
import assert from "node:assert/strict";
import { agents } from "../src/agents/index.js";
import { buildSystem } from "../src/core/agent.js";
import { requestHumanApproval, escalateToHuman } from "../src/tools/common.js";
import { pending } from "../src/core/approval.js";

assert.equal(agents.length, 1);
for (const a of agents) {
  assert.ok(a.tools.length > 0, a.id);
  assert.equal(new Set(a.tools.map((t) => t.name)).size, a.tools.length, `dup tool in ${a.id}`);
  assert.ok(buildSystem(a).includes("MBAP"), a.id);
  assert.ok(a.tools.some((t) => t.name === "escalate_to_human" || t.name === "request_approval"), `${a.id} has no human exit`);
}
await requestHumanApproval.run({ action: "credit_extension", details: "x" });
assert.equal(pending.length, 1);
assert.match(String(await escalateToHuman.run({ priority: "critical", reason: "spill" })), /ESC-0001/);
import { getAirport, searchAirports, regionOf, airportMeta } from "../src/data/airports.js";
assert.ok(airportMeta.count > 7000);
assert.equal(getAirport("omdb")?.iata, "DXB");
assert.equal(getAirport("NBO")?.icao, "HKJK");
assert.equal(searchAirports("dubai").some((a) => a.icao === "OMDB"), true);
assert.equal(searchAirports("isafjordur").length > 0, true); // accent-insensitive
assert.equal(regionOf("HKJK"), "East & North-East Africa");
assert.equal(getAirport("NOPE"), undefined);
// --- Microsoft 365 mail (Graph) with a mocked fetch ---
import { sendMail, resetMailTokenForTests } from "../src/core/mail.js";
import { mdToHtml } from "../src/core/markdown.js";
{
  const calls: { url: string; init: any }[] = [];
  const realFetch = globalThis.fetch;
  let sendStatus = 202;
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), init });
    if (String(url).includes("login.microsoftonline.com")) return new Response(JSON.stringify({ access_token: "tok123", expires_in: 3600 }), { status: 200 });
    return new Response(sendStatus === 202 ? "" : "denied", { status: sendStatus });
  }) as any;
  Object.assign(process.env, { MS_TENANT_ID: "tenant-1", MS_CLIENT_ID: "client-1", MS_CLIENT_SECRET: "secret-1", MAIL_SENDER: "accounts@mbap.example" });
  resetMailTokenForTests();
  await sendMail({ to: "ap@demo-charter.example", subject: "Hi", body: "<p>x</p>", html: true, gate: { audience: "client" }, kind: "report", ref: "t" });
  await sendMail({ to: "ap@demo-charter.example", subject: "Hi2", body: "plain", gate: { audience: "client" }, kind: "collection", ref: "t" });
  assert.equal(calls.filter((c) => c.url.includes("login.microsoftonline.com/tenant-1/oauth2/v2.0/token")).length, 1, "token is cached");
  const send = calls.filter((c) => c.url.includes("/sendMail"));
  assert.equal(send.length, 2);
  assert.equal(send[0].url, "https://graph.microsoft.com/v1.0/users/accounts%40mbap.example/sendMail");
  assert.equal(send[0].init.headers.authorization, "Bearer tok123");
  const body = JSON.parse(send[0].init.body);
  assert.equal(body.message.body.contentType, "HTML");
  assert.equal(body.message.toRecipients[0].emailAddress.address, "ap@demo-charter.example");
  assert.equal(JSON.parse(send[1].init.body).message.body.contentType, "Text");
  sendStatus = 403;
  await assert.rejects(sendMail({ to: "a@b.co", subject: "s", body: "b", gate: { audience: "client" }, kind: "report", ref: "t" }), /sendMail failed \(403\)/);
  process.env.MAIL_DRY_RUN = "1"; const before = calls.length;
  await sendMail({ to: "a@b.co", subject: "dry", body: "b", gate: { audience: "client" }, kind: "report", ref: "t" });
  assert.equal(calls.length, before, "dry run never calls Graph");
  for (const k of ["MS_TENANT_ID", "MS_CLIENT_ID", "MS_CLIENT_SECRET", "MAIL_SENDER", "MAIL_DRY_RUN"]) delete process.env[k];
  globalThis.fetch = realFetch;
}
// --- report HTML is escaped (no injected tags/links) and renders tables ---
const h = mdToHtml("# T\n- <script>alert(1)</script> **bold**\n\n| a | b |\n|---|---|\n| 1 | <img src=x onerror=y> |");
assert.ok(!h.includes("<script>") && !h.includes("<img") && h.includes("&lt;script&gt;") && h.includes("<strong>bold</strong>") && h.includes("<table"));
console.log("smoke ok");
