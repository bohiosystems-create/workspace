import { scheduleTime } from "./clock.js";
import { audit } from "./audit.js";
import { slaNudges } from "./quoting.js";
import { securityDigestIfDue } from "./securityDigest.js";
import { instinctReportIfDue } from "./instinctGuard.js";
import { chaseLatePrices } from "./supplierCadence.js";
import { dailySheetIfDue } from "./dailyPrice.js";
import { modelPricesIfDue } from "./modelCatalog.js";
import { pendingPricesReminder } from "./supplierInbox.js";
import { sweepSourcing } from "./sourcing.js";
import { clientChases } from "./lifecycle.js";
import { volumeAlert } from "./volumeWatch.js";
import { pollInbox } from "./inbound.js";

/** The schedule clock (clock.ts). The tz argument is kept for callers; the Settings time zone decides. */
export function nowInTz(_tz: string, d = new Date()) { const t = scheduleTime(d); return { date: t.date, hm: t.hm }; }

/**
 * The scheduler: one pass every 30 seconds, all in code, no model calls except what a client message needs.
 * Inbox poll, owner chase every 4 minutes and the call at 10, client notes after 60 minutes, quote expiry, the sourcing sweep
 * (1 h note to the client, 6 h of owner silence and the polite "we cannot help"), volume watch, and the weekly security check.
 */
let busy = false;
export async function tick(): Promise<string[]> {
  if (busy) return []; busy = true; const done: string[] = [];
  try {
    for (const [name, job] of [["inbox", pollInbox], ["sla", slaNudges], ["volume", volumeAlert], ["sourcing", sweepSourcing], ["client chases", clientChases], ["security", securityDigestIfDue], ["instinct report", instinctReportIfDue], ["supplier price chase", chaseLatePrices], ["daily price sheet", dailySheetIfDue], ["prices waiting reminder", pendingPricesReminder], ["model prices", () => modelPricesIfDue()]] as [string, () => Promise<unknown>][]) {
      try { await job(); done.push(name); } catch (e) { audit({ type: "scheduler_job_failed", job: name, error: String(e).slice(0, 150) }); console.error(`scheduler ${name}:`, e); }
    }
  } finally { busy = false; }
  return done;
}
export function startScheduler() { setInterval(() => { void tick(); }, 30_000); }
