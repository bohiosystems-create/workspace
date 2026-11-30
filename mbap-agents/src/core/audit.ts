import { appendFileSync, mkdirSync } from "node:fs";
import { DATA_DIR } from "./persist.js";

/** Append-only JSONL audit trail: every tool call, escalation and approval request. */
export function audit(event: Record<string, unknown>) {
  try {
    mkdirSync(DATA_DIR(), { recursive: true });
    appendFileSync(`${DATA_DIR()}/audit.jsonl`, JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n");
  } catch { /* auditing must never break a customer reply */ }
}
