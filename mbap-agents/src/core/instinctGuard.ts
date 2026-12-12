import { waConfigured } from "./whatsapp.js";
import { randomBytes } from "node:crypto";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { tellOwner } from "./ownerNotify.js";
import { isOwnerNumber } from "./lines.js";
import * as Q from "./quoting.js";
import { judgeOwnerDecision } from "./replyJudge.js";
import { withCostRef } from "./usage.js";
import * as L from "./logistics.js";

/**
 * A client's acceptance is held until the owner confirms it: no sale, booking or logistics job before that.
 * (Instinct, the external sales agent, was removed on the owner's request on 12 Dec 2026: no outside system reads or sends anything any more.)
 */

// ---- (c) acceptances wait for the owner ------------------------------------------------------------------------
interface Pending { quoteId: string; details: Omit<L.SaleInput, "quoteId">; at: string; code: string }
const pend = () => loadJson<Record<string, Pending>>("instinct-accepts", {});
export const pendingAccept = (quoteId: string) => pend()[quoteId];
export const pendingAccepts = () => Object.values(pend());

/** Instinct says the client accepted: hold it and ask the owner. A sale that the owner already confirmed takes further flight details straight away. */
export async function holdAccept(quoteId: string, details: Omit<L.SaleInput, "quoteId">, now = new Date(), opts: { /** false: the caller tells the owner itself (auto-confirm decides first, so the owner gets one message) */ notify?: boolean } = {}): Promise<{ ok: true; held: boolean; job?: L.SaleResult } | { ok: false; error: string }> {
  const q = Q.getQuote(quoteId); if (!q) return { ok: false, error: "unknown quoteId" };
  if (L.listJobs().some((j) => j.quoteId === q.id && j.status !== "cancelled")) return { ok: true, held: false, job: await L.confirmSale({ quoteId, ...details }, "panel", now) };
  if (q.status !== "sent" && !(q.status === "expired" && q.sent)) return { ok: false, error: `quote ${q.id} has not been sent to the customer (it is ${q.status}): only a quotation the owner approved can be accepted` };
  const s = pend(), prev = s[quoteId], clean = Object.fromEntries(Object.entries(details).filter(([, v]) => v !== undefined));
  s[quoteId] = { quoteId, details: { ...(prev?.details ?? {}), ...clean }, at: now.toISOString(), code: prev?.code ?? randomBytes(4).toString("hex").slice(0, 6).toUpperCase() }; saveJson("instinct-accepts", s);
  audit({ type: "instinct_accept_held", quote: quoteId, update: !!prev });
  if (!prev && opts.notify !== false) await askOwnerToConfirm(quoteId);
  return { ok: true, held: true };
}
/** The "Confirm acceptance" message to the owner (email and WhatsApp), sent once per held acceptance. */
export async function askOwnerToConfirm(quoteId: string): Promise<void> {
    const s = pend(), q = Q.getQuote(quoteId); if (!q || !s[quoteId]) return; const d = s[quoteId].details, f = Object.entries(d).map(([k, v]) => `  ${k}: ${v}`).join("\n") || "  (no flight details yet)";
    await tellOwner(`Confirm acceptance: ${q.id} ${q.airport ?? ""}`, `${q.contact.company ?? q.contact.name ?? q.contact.email ?? q.contact.phone} accepted ${q.id}: ${q.litres?.toLocaleString("en-US") ?? "?"} L at ${q.airport ?? "?"}, USD ${q.priceUsdPerL ?? "?"}/L.\n\nNothing has been recorded yet: no sale, no booking, no fuel arrangements. Check with the client if anything looks unusual.\n\nFlight details so far:\n${f}\n\n${waConfigured() ? `To confirm: reply YES on WhatsApp (or "YES ${q.id}"), or tick it in tellus (Logistics, Waiting for you), or reply to this email with: confirm ${s[quoteId].code}\nTo refuse: NO on WhatsApp, the cross in tellus, or refuse ${s[quoteId].code} by email.` : `To confirm: reply to this email with: confirm ${s[quoteId].code}, or tick it in tellus (Logistics, Waiting for you).\nTo refuse: reply with: refuse ${s[quoteId].code}, or the cross in tellus.`}`, `accept:${q.id}`).catch(() => undefined);
}
/** The owner's answer. Only the owner (panel, owner desk, verified owner email with the code, owner WhatsApp number) reaches this. */
export async function decideAccept(quoteId: string, confirm: boolean, now = new Date()): Promise<string> {
  const s = pend(), p = s[quoteId]; if (!p) return `${quoteId}: no acceptance is waiting.`;
  delete s[quoteId]; saveJson("instinct-accepts", s);
  if (!confirm) { audit({ type: "instinct_accept_refused", quote: quoteId }); return `${quoteId}: acceptance refused. Nothing was recorded. Instinct still sees the quote as sent; tell the client yourself if needed.`; }
  const r = await L.confirmSale({ quoteId, ...p.details }, "panel", now);
  if (!r.ok) { audit({ type: "instinct_accept_failed", quote: quoteId, error: r.error.slice(0, 120) }); return `${quoteId}: not recorded: ${r.error}. Ask Instinct to send the acceptance again with corrected details.`; }
  audit({ type: "instinct_accept_confirmed", quote: quoteId, job: r.job.id });
  return `${quoteId}: sale confirmed as ${r.job.id} (${r.job.status}).${r.missing.length ? ` Still needed from the client: ${r.missing.map((k) => L.REQUIRED_LABELS[k]).join("; ")}.` : ""}`;
}
/** The owner replies to the "Confirm acceptance" email: "confirm 3FA9C1" or "refuse 3FA9C1". Called only for verified owner mail. */
export async function acceptEmail(subject: string, body: string, now = new Date()): Promise<string | null> {
  const m = /^\s*(confirm|refuse)\b[ \t]*([A-Fa-f0-9]{6})?/im.exec(body.trim().split(/\r?\n/).find((l) => l.trim()) ?? ""); if (!m) return null;
  const id = (/\bQ-\d{4}\b/i.exec(subject) ?? /\bQ-\d{4}\b/i.exec(body))?.[0].toUpperCase(), p = id ? pendingAccept(id) : undefined;
  if (!id || !p) return `${id ?? "That quote"}: no acceptance is waiting, so nothing was changed.`;
  if ((m[2] ?? "").toUpperCase() !== p.code) return `${id}: not changed. Reply with "confirm" or "refuse" and the code from the "Confirm acceptance" email, or use tellus.`;
  return decideAccept(id, /^confirm$/i.test(m[1]), now);
}
/**
 * From an owner WhatsApp number while acceptances wait: the exact "confirm acceptance Q-0003" / "refuse acceptance Q-0003" by code; any other wording
 * ("yes", "go ahead with the Nairobi one", "no, refuse it") is read by the cheap AI model. "ok", "thanks" and anything unsure change nothing and go to the owner desk.
 * Without the AI only a bare YES or NO (with the quote number when several wait) counts.
 */
export async function acceptCommand(from: string, text: string): Promise<string | null> {
  if (!isOwnerNumber(from)) return null;
  const m = /^\s*(confirm|refuse)\s+(?:acceptance\s+)?(Q-\d{4,})\b/i.exec(text); if (m) return pendingAccept(m[2].toUpperCase()) ? decideAccept(m[2].toUpperCase(), /^confirm$/i.test(m[1])) : null;
  const waiting = pendingAccepts(); if (!waiting.length || text.trim().length > 300) return null;
  const list = waiting.map((p) => { const q = Q.getQuote(p.quoteId); return `${p.quoteId} (${q?.contact.company ?? q?.contact.name ?? q?.contact.email ?? "?"}, ${q?.airport ?? "?"}, ${q?.litres ?? "?"} L)`; }).join("; ");
  let decision: "confirm" | "refuse" | "none" = "none", id: string | undefined, sure = false;
  const j = await withCostRef(waiting.length === 1 ? waiting[0].quoteId : undefined, () => judgeOwnerDecision(text, list));
  if (j) { decision = j.decision; id = j.quoteId; sure = j.sure; }
  else { const y = /^\s*(yes|no)\b[\s,.!]*(Q-\d{4,})?[\s.!]*$/i.exec(text); if (y) { decision = /^yes$/i.test(y[1]) ? "confirm" : "refuse"; id = y[2]?.toUpperCase(); sure = true; } }
  audit({ type: "owner_accept_reply_judged", decision, sure, ai: !!j });
  if (decision === "none" || !sure) return null; // not a decision: the owner desk answers as usual
  id ??= waiting.length === 1 ? waiting[0].quoteId : undefined;
  if (!id || !pendingAccept(id)) return `${waiting.length} acceptances are waiting (${list}). Nothing was changed: say which one, for example "yes ${waiting[0].quoteId}".`;
  return decideAccept(id, decision === "confirm");
}
