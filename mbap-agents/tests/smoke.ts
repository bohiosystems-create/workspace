import assert from "node:assert/strict";
import { agents } from "../src/agents/index.js";
import { buildSystem } from "../src/core/agent.js";
import { createFuelRequest, checkAvailability } from "../src/tools/fuel.js";
import { marginCalc, priceCheck } from "../src/tools/finance.js";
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
assert.match(String(await createFuelRequest.run({ customer: "X", product: "jet-a1", litres: 5000, site: "S", window: "w", urgent: false })), /logged/);
assert.equal(JSON.parse(String(await checkAvailability.run({ product: "jet-a1", litres: 100000 })))[1].covers, false);
assert.equal(JSON.parse(String(await scoreLead.run({ monthlyLitres: 250000, decisionMaker: true, hasCurrentSupplier: true, needWithinDays: 20, creditApprovedOrCash: true }))).tier.startsWith("hot"), true);
await requestHumanApproval.run({ action: "credit_extension", details: "x" });
assert.equal(pending.length, 1);
assert.match(String(await escalateToHuman.run({ priority: "critical", reason: "spill" })), /ESC-0001/);
assert.equal(priceCheck(1.12, 1000, "Y1").status, "REJECT_AT_OR_BELOW_COST");
assert.equal(priceCheck(1.13, 1000, "Y1").status, "NEEDS_APPROVAL_BELOW_YEAR_AVERAGE");
assert.equal(priceCheck(1.139, 1000, "Y1").status, "WITHIN_AUTHORITY");
assert.equal(priceCheck(1.205, 1000, "Y3").status, "WITHIN_AUTHORITY");
assert.equal(priceCheck(1.3, 1000, "Y3").status, "ABOVE_LIST");
assert.equal(priceCheck(1.166, 1_000_000, "Y2").totalMargin, 46000);
assert.ok(agents.find((a) => a.id === "sdr-ae")!.tools.some((t) => t.name === "price_check"));
import { sendCollectionEmail, createInvoice, issueInvoice } from "../src/tools/billing.js";
import { invoices } from "../src/data/store.js";
import { stageFor } from "../src/core/dunning.js";
import { readFileSync } from "node:fs";
assert.deepEqual([stageFor(0), stageFor(3), stageFor(7), stageFor(30), stageFor(60)], [null, "friendly_reminder", "firm_reminder", "final_reminder", "escalation"]);
// INV-0001 is 12 days overdue => max firm_reminder
assert.match(await sendCollectionEmail({ invoiceId: "INV-0001", stage: "final_reminder", subject: "s", message: "m" }), /strongest allowed stage is firm_reminder/);
assert.match(await sendCollectionEmail({ invoiceId: "INV-0001", stage: "firm_reminder", subject: "Payment overdue", message: "Please settle." }), /^Sent firm_reminder/);
assert.match(await sendCollectionEmail({ invoiceId: "INV-0001", stage: "friendly_reminder", subject: "s", message: "m" }), /wait at least 5 days/);
const mail = readFileSync("data-out/outbox.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l)).pop();
assert.equal(mail.to, "ap@demo-charter.example");
assert.ok(mail.body.includes("USD 170,850.00") && mail.body.includes("INV-0001"));
// 47 days overdue => escalation is queued, never emailed
const before = pending.length;
assert.match(await sendCollectionEmail({ invoiceId: "INV-0002", stage: "escalation", subject: "s", message: "Propose supply hold." }), /Queued for human approval/);
assert.equal(pending.length, before + 1);
// disputed invoices are not chased
invoices.get("INV-0002")!.status = "disputed";
assert.match(await sendCollectionEmail({ invoiceId: "INV-0002", stage: "firm_reminder", subject: "s", message: "m" }), /disputed/);
// invoice creation is price-gated
assert.match(createInvoice({ customer: "Demo Charter Ltd", litres: 1000, pricePerLitre: 1.12, contractYear: "Y1", termsDays: 30 }), /buy cost/);
assert.match(createInvoice({ customer: "Demo Charter Ltd", litres: 1000, pricePerLitre: 1.13, contractYear: "Y1", termsDays: 30 }), /below the contract-year average/);
assert.match(createInvoice({ customer: "Nobody", litres: 1, pricePerLitre: 1.2, contractYear: "Y1", termsDays: 30 }), /unknown customer/);
const ok = createInvoice({ customer: "Demo Charter Ltd", litres: 20000, pricePerLitre: 1.139, contractYear: "Y1", termsDays: 30 });
assert.match(ok, /Draft INV-0003/);
assert.match(await issueInvoice("INV-0003"), /Issued INV-0003/);
assert.match(await issueInvoice("INV-0003"), /REFUSED/);
console.log("smoke ok");
