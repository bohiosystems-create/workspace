import { appendFileSync, mkdirSync } from "node:fs";
import { audit } from "./audit.js";

export interface Mail { to: string; subject: string; body: string; kind: "invoice" | "collection"; ref: string }

/**
 * Mail adapter. STUB: writes to data-out/outbox.jsonl instead of sending.
 * To go live, replace the body of sendMail with your provider (SES / SendGrid / M365 Graph).
 * Every outbound email is audited. The recipient is ALWAYS the billing contact on file; no tool lets the model choose an address.
 */
export async function sendMail(m: Mail): Promise<string> {
  const id = `MAIL-${Date.now().toString(36)}`;
  mkdirSync("data-out", { recursive: true });
  appendFileSync("data-out/outbox.jsonl", JSON.stringify({ id, ts: new Date().toISOString(), ...m }) + "\n");
  audit({ type: "email_sent", id, to: m.to, kind: m.kind, ref: m.ref, subject: m.subject });
  return id;
}
