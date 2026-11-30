import { appendFileSync, mkdirSync } from "node:fs";

/** Append-only JSONL audit trail: every tool call, escalation and approval request. */
export function audit(event: Record<string, unknown>) {
  try {
    mkdirSync("data-out", { recursive: true });
    appendFileSync("data-out/audit.jsonl", JSON.stringify({ ts: new Date().toISOString(), ...event }) + "\n");
  } catch { /* auditing must never break a customer reply */ }
}
