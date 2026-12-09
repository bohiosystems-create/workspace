// tellus Analytics: the figures behind the page.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
process.env.MBAP_DATA_DIR = mkdtempSync(join(tmpdir(), "mbap-ana-"));
const { saveJson } = await import("../src/core/persist.js");
const { analytics } = await import("../src/core/analytics.js");
const q = (id: string, created: string, o: any = {}) => ({ id, created, updated: created, status: "sent", channel: "email", contact: { company: "Air" }, product: "Jet A-1", request: "", flags: [], missing: [], infoRequests: 0, ...o });
saveJson("quotes", { seq: 5, processed: [], acks: {}, promises: {}, quotes: [
  q("Q-0001", "2026-11-03T08:00:00Z", { priceUsdPerL: 1.0, costUsdPerL: 0.98, litres: 10000 }),
  q("Q-0002", "2026-11-03T09:00:00Z", { revisionOf: "Q-0001" }), // a revision: the same request
  q("Q-0003", "2026-12-02T09:00:00Z", { priceUsdPerL: 1.1, costUsdPerL: 1.085, litres: 5000 }),
  q("Q-0004", "2026-12-05T09:00:00Z", { contact: { company: "TEST" }, priceUsdPerL: 1, costUsdPerL: 0.9, litres: 100 }),
  q("Q-0005", "2026-12-06T09:00:00Z") ] });
const job = (id: string, quoteId: string, litres: number, at: string) => ({ id, quoteId, created: at, updated: at, status: "fuelled", actualLitres: litres, quotedLitres: litres, events: [{ ts: at, text: `fuelled: ${litres} litres` }] });
saveJson("logistics", { n: 3, jobs: [job("U-0001", "Q-0001", 9800, "2026-11-10T12:00:00Z"), job("U-0002", "Q-0003", 5000, "2026-12-07T12:00:00Z"), job("U-0003", "Q-0004", 100, "2026-12-07T12:00:00Z")], messages: [], parties: [], alerts: [] });
saveJson("bookings", { n: 2, list: [{ id: "B-1", quoteId: "Q-0001", priceUsdPerL: 1.0, finalInvoiceUsd: 9800, paid: { at: "x", amountUsd: 9800, proof: "p" } }, { id: "B-2", quoteId: "Q-0003", priceUsdPerL: 1.1 }] });
const now = new Date("2026-12-09T10:00:00Z");
const all = analytics({ group: "month" }, now);
assert.deepEqual([all.from, all.to, all.buckets.map((b) => b.key)], ["2026-11-03", "2026-12-09", ["2026-11", "2026-12"]]);
const t = all.totals;
assert.deepEqual([t.rfqs, t.fulfilled, t.fulfilledPct, t.revenueUsd, t.revenuePaidUsd, t.litres, t.avgUpliftL], [3, 2, 67, 15300, 9800, 14800, 7400], "revisions and TEST are not counted; revenue = final invoice, else price x litres");
assert.deepEqual([t.feesUsd, t.feesCollectedUsd, t.avgFeeUsdPerL], [271, 196, 0.0183], "fee = (price - cost) x litres; collected = paid only");
assert.deepEqual(all.buckets.map((b) => [b.rfqs, b.fulfilled, b.revenueUsd]), [[1, 1, 9800], [2, 1, 5500]]);
const dec = analytics({ from: "2026-12-01", to: "2026-12-09", group: "day", includeTest: true }, now);
assert.equal(dec.buckets.length, 9); assert.deepEqual([dec.totals.rfqs, dec.totals.fulfilled], [3, 2], "with TEST included");
assert.equal(dec.buckets.find((b) => b.key === "2026-12-07")!.avgUpliftL, 2550); assert.equal(dec.buckets.find((b) => b.key === "2026-12-01")!.avgUpliftL, null, "no delivery: a gap, not zero");
assert.deepEqual(analytics({ from: "2026-12-01", to: "2026-12-09", group: "week" }, now).buckets.map((b) => b.key), ["2026-11-30", "2026-12-07"], "weeks start on Monday");
console.log("analytics ok");
