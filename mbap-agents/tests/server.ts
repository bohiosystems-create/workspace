// Starts the real server on a random port with a temp data dir; exercises auth, agent selection, settings and report-format editing (no LLM calls).
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-"));
process.env.MBAP_API_TOKEN = "t0k";
process.env.PORT = String(20000 + Math.floor(Math.random() * 10000));
await import("../src/server.js");
await new Promise((r) => setTimeout(r, 300));
const base = `http://localhost:${process.env.PORT}`;
const call = (path: string, body?: unknown, auth = true) =>
  fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { ...(auth ? { authorization: "Bearer t0k" } : {}), "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

assert.equal((await call("/api/state", undefined, false)).status, 401);
const ui = await fetch(base + "/"); assert.equal(ui.status, 200); assert.match(await ui.text(), /MBAP Agents/);
const st = await (await call("/api/state")).json() as any;
assert.equal(st.agents.length, 6); assert.ok(st.agents.every((a: any) => a.enabled && a.report.time === "07:00" && a.report.format.length > 20));
assert.equal(st.timezone, "Asia/Dubai");

// select which agents you want
assert.equal((await call("/api/agents/legal", { enabled: false })).status, 200);
assert.equal((await call("/api/agents/cfo", { report: { time: "06:30" } })).status, 200);
assert.equal((await call("/api/agents/cfo", { report: { time: "25:99" } })).status, 400);
const st2 = await (await call("/api/state")).json() as any;
assert.equal(st2.agents.find((a: any) => a.id === "legal").enabled, false);
assert.equal(st2.agents.find((a: any) => a.id === "cfo").report.time, "06:30");
// a switched-off agent can't be talked to (rejected before any model call)
assert.equal((await call("/api/chat", { session: "s", message: "hello", agent: "legal" })).status, 409);
// external contacts can never reach internal agents even if enabled
assert.equal((await call("/api/chat", { session: "e", message: "hi", agent: "cfo", external: true })).status, 409);

// format editing + undo, with history
const original = st.agents.find((a: any) => a.id === "cmo").report.format;
await call("/api/agents/cmo", { report: { format: "Short report: three bullets only, most important first, then one recommendation." } });
let cmo = (await (await call("/api/state")).json() as any).agents.find((a: any) => a.id === "cmo");
assert.match(cmo.report.format, /three bullets/); assert.equal(cmo.report.history[0], original);
await call("/api/agents/cmo", { undoFormat: true });
cmo = (await (await call("/api/state")).json() as any).agents.find((a: any) => a.id === "cmo");
assert.equal(cmo.report.format, original);
// owner email validation; voice endpoints disabled without a key
assert.equal((await call("/api/settings", { ownerEmail: "not-an-email" })).status, 400);
assert.equal((await call("/api/settings", { ownerEmail: "owner@example.com" })).status, 200);
assert.equal((await fetch(base + "/api/stt", { method: "POST", headers: { authorization: "Bearer t0k" }, body: "x" })).status, 501);
// reports refuse to run without an API key, but never crash the server
assert.equal((await call("/api/reports/nope/run", {})).status, 404);
console.log("server ok");
process.exit(0);
