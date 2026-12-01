import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { customers, invoices, nextId, saveInvoices, type Invoice } from "../data/store.js";
import { priceCheck } from "./finance.js";
import { sendMail } from "../core/mail.js";
import { mailboxOf } from "../core/mailboxes.js";
import { requestApproval } from "../core/approval.js";
import { audit } from "../core/audit.js";
import { COOLDOWN_DAYS, STAGES, daysBetween, stageFor, type Stage } from "../core/dunning.js";

const fmt = (n: number, c: string) => `${c} ${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Facts block appended by CODE to every email, so amounts/dates can never be misstated by the model. */
function facts(v: Invoice) {
  return `\n\n---\nInvoice ${v.id} | ${v.litres.toLocaleString("en-US")} L Jet A-1 @ ${v.currency} ${v.pricePerLitre.toFixed(3)}/L | Amount due: ${fmt(v.amount, v.currency)} | Due date: ${v.due}\nMBAP Accounts Receivable`;
}

export function createInvoice(i: { customer: string; litres: number; pricePerLitre: number; contractYear: "Y1" | "Y2" | "Y3"; termsDays: number; orderId?: string }) {
  const c = customers.get(i.customer);
  if (!c) return "REFUSED: unknown customer. Create the customer record (with billing contact) first.";
  const chk = priceCheck(i.pricePerLitre, i.litres, i.contractYear);
  if (chk.status === "REJECT_AT_OR_BELOW_COST") return "REFUSED: price is at or below MBAP's buy cost. Escalate to the CFO owner.";
  if (chk.status === "NEEDS_APPROVAL_BELOW_YEAR_AVERAGE") return "REFUSED: price is below the contract-year average. A human must approve it (request_approval) and issue this invoice.";
  const id = nextId("INV", invoices.size);
  invoices.set(id, { id, customer: c.name, billingEmail: c.billingEmail, orderId: i.orderId, litres: i.litres, pricePerLitre: i.pricePerLitre, amount: +(i.litres * i.pricePerLitre).toFixed(2), currency: "USD", termsDays: i.termsDays, status: "draft", notes: [] });
  saveInvoices(); audit({ type: "invoice_created", id, customer: c.name });
  return `Draft ${id} created for ${fmt(+(i.litres * i.pricePerLitre).toFixed(2), "USD")}. Issue it with issue_invoice.`;
}

export async function issueInvoice(invoiceId: string, now = new Date()) {
  const v = invoices.get(invoiceId);
  if (!v) return "Unknown invoice.";
  if (v.status !== "draft") return `REFUSED: ${v.id} is ${v.status}, only drafts can be issued.`;
  v.issued = iso(now); v.due = iso(new Date(now.getTime() + v.termsDays * 864e5)); v.status = "issued"; saveInvoices();
  const body = `Dear ${v.customer} accounts team,\n\nPlease find our invoice for your recent jet fuel supply. Payment is due ${v.due} (${v.termsDays} days). Please quote ${v.id} as the payment reference.\n\nThank you for flying with MBAP.` + facts(v);
  const mail = await sendMail({ to: v.billingEmail, subject: `MBAP invoice ${v.id}: due ${v.due}`, body, kind: "invoice", ref: v.id, from: mailboxOf("cfo") });
  return `Issued ${v.id}, due ${v.due}, emailed to billing contact (${mail}).`;
}

export const createInvoiceTool = betaZodTool({
  name: "create_invoice",
  description: "Create a DRAFT invoice for delivered litres. The price is validated against pricing rules; below-cost or below-year-average prices are refused. Payment terms must be supplied (they are not defined company-wide yet: use the customer's agreed terms or ask).",
  inputSchema: z.object({ customer: z.string(), litres: z.number().positive(), pricePerLitre: z.number(), contractYear: z.enum(["Y1", "Y2", "Y3"]), termsDays: z.number().int().min(0).max(120), orderId: z.string().optional() }),
  run: async (i) => createInvoice(i),
});

export const issueInvoiceTool = betaZodTool({
  name: "issue_invoice",
  description: "Issue a draft invoice: sets issue/due dates and emails it to the billing contact on file.",
  inputSchema: z.object({ invoiceId: z.string() }),
  run: async ({ invoiceId }) => issueInvoice(invoiceId),
});

export const overdueTool = betaZodTool({
  name: "get_overdue_invoices",
  description: "List overdue invoices with days overdue, the maximum chasing stage currently allowed, last chase date and whether chasing is paused (dispute or promise to pay).",
  inputSchema: z.object({}),
  run: async () => {
    const now = new Date();
    return JSON.stringify([...invoices.values()].filter((v) => v.status !== "paid" && v.status !== "draft" && v.due && daysBetween(v.due, now) > 0).map((v) => {
      const d = daysBetween(v.due!, now);
      const paused = v.status === "disputed" || (!!v.promisedPayDate && v.promisedPayDate >= iso(now));
      return { invoice: v.id, customer: v.customer, amount: v.amount, daysOverdue: d, maxAllowedStage: stageFor(d), lastChased: v.lastChased ?? null, lastStage: v.stageSent ?? null, chasingPaused: paused, status: v.status, promisedPayDate: v.promisedPayDate ?? null };
    }));
  },
});

export async function sendCollectionEmail(i: { invoiceId: string; stage: Stage; subject: string; message: string }, now = new Date()) {
  const v = invoices.get(i.invoiceId);
  if (!v || !v.due) return "REFUSED: unknown or unissued invoice.";
  if (v.status === "paid") return "REFUSED: invoice already paid.";
  if (v.status === "disputed") return "REFUSED: invoice is disputed; chasing is paused until a human resolves it.";
  if (v.promisedPayDate && v.promisedPayDate >= iso(now)) return `REFUSED: customer promised to pay by ${v.promisedPayDate}; do not chase before then.`;
  const days = daysBetween(v.due, now);
  const allowed = stageFor(days);
  if (!allowed) return "REFUSED: invoice is not overdue yet.";
  if (STAGES.indexOf(i.stage) > STAGES.indexOf(allowed)) return `REFUSED: at ${days} days overdue the strongest allowed stage is ${allowed}.`;
  if (i.stage === "escalation") {
    return requestApproval("collections_escalation", `Invoice ${v.id}, ${v.customer}, ${fmt(v.amount, v.currency)}, ${days} days overdue. Last stage sent: ${v.stageSent ?? "none"}. Proposed: supply hold / formal demand / legal. ${i.message}`);
  }
  if (v.lastChased && daysBetween(v.lastChased, now) < COOLDOWN_DAYS) return `REFUSED: chased on ${v.lastChased}; wait at least ${COOLDOWN_DAYS} days between emails.`;
  const body = `Dear ${v.customer} accounts team,\n\n${i.message}` + facts(v) + "\n\nIf you have already paid, please send the remittance advice and ignore this message. If you dispute any part of this invoice, reply and tell us what and why.";
  const mail = await sendMail({ to: v.billingEmail, subject: i.subject, body, kind: "collection", ref: v.id, from: mailboxOf("cfo") });
  v.lastChased = iso(now); v.stageSent = i.stage; saveInvoices();
  return `Sent ${i.stage} for ${v.id} to the billing contact on file (${mail}).`;
}

export const collectionEmailTool = betaZodTool({
  name: "send_collection_email",
  description: "Send a payment-chasing email for one overdue invoice to the billing contact on file (you cannot choose the address). Stage must not exceed the allowed stage for the days overdue; 'escalation' is never sent, it is queued for human approval. The system appends the exact invoice facts, so write only the message text: courteous, specific, no threats at friendly/firm stages.",
  inputSchema: z.object({ invoiceId: z.string(), stage: z.enum(STAGES), subject: z.string(), message: z.string().describe("Body text only, no invoice numbers/amounts needed (appended automatically)") }),
  run: async (i) => sendCollectionEmail(i),
});

export const promiseTool = betaZodTool({
  name: "log_payment_promise",
  description: "Record that a customer promised to pay on a date; pauses chasing until then.",
  inputSchema: z.object({ invoiceId: z.string(), promisedDate: z.string().describe("YYYY-MM-DD"), note: z.string().optional() }),
  run: async (i) => { const v = invoices.get(i.invoiceId); if (!v) return "Unknown invoice."; v.promisedPayDate = i.promisedDate; if (i.note) v.notes.push(i.note); saveInvoices(); return `Chasing ${v.id} paused until ${i.promisedDate}.`; },
});

export const disputeTool = betaZodTool({
  name: "flag_dispute",
  description: "Mark an invoice disputed (quality claim, price disagreement, wrong volume). Stops all chasing and hands it to a human.",
  inputSchema: z.object({ invoiceId: z.string(), reason: z.string() }),
  run: async (i) => { const v = invoices.get(i.invoiceId); if (!v) return "Unknown invoice."; v.status = "disputed"; v.notes.push(i.reason); saveInvoices(); return requestApproval("invoice_dispute_review", `${v.id} ${v.customer}: ${i.reason}`); },
});
