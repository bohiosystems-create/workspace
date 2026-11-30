import assert from "node:assert/strict";
import { agents } from "../src/agents/index.js";
import { buildSystem } from "../src/core/agent.js";
import { createFuelRequest, checkAvailability } from "../src/tools/fuel.js";
import { marginCalc } from "../src/tools/finance.js";
import { scoreLead } from "../src/tools/sales.js";
import { requestHumanApproval, escalateToHuman } from "../src/tools/common.js";
import { pending } from "../src/core/approval.js";

assert.equal(agents.length, 6);
for (const a of agents) {
  assert.ok(a.tools.length > 0, a.id);
  assert.equal(new Set(a.tools.map((t) => t.name)).size, a.tools.length, `dup tool in ${a.id}`);
  assert.ok(buildSystem(a).includes("MBAP"), a.id);
  assert.ok(a.tools.some((t) => t.name === "escalate_to_human" || t.name === "request_approval"), `${a.id} has no human exit`);
}
const r = JSON.parse(String(await marginCalc.run({ pricePerLitre: 2, costPerLitre: 1.8, litres: 100000, logisticsPerLitre: 0.05, creditDays: 30, costOfCapitalPct: 8 })));
assert.equal(r.grossMargin, 15000);
assert.equal(r.financingCost, 1315.07);
assert.match(String(await createFuelRequest.run({ customer: "X", product: "diesel", litres: 5000, site: "S", window: "w", urgent: false })), /logged/);
assert.equal(JSON.parse(String(await checkAvailability.run({ product: "diesel", litres: 100000 })))[1].covers, false);
assert.equal(JSON.parse(String(await scoreLead.run({ monthlyLitres: 250000, decisionMaker: true, hasCurrentSupplier: true, needWithinDays: 20, creditApprovedOrCash: true }))).tier.startsWith("hot"), true);
await requestHumanApproval.run({ action: "credit_extension", details: "x" });
assert.equal(pending.length, 1);
assert.match(String(await escalateToHuman.run({ priority: "critical", reason: "spill" })), /ESC-0001/);
console.log("smoke ok");
