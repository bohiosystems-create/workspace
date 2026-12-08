import { lineTotalUsd } from "./money.js";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { recordMetered, recordPaymentProof } from "./pricingModel.js";

/**
 * The CFO's book of sales. At confirmation a booking and an estimated invoice are logged (quoted litres x quoted price). When the fuel is metered the invoice is
 * restated on the METERED litres (we are paid on what was uplifted). Payment is logged only on proof, never on a client's word.
 */
export interface Booking { id: string; quoteId: string; client: string; airport: string; upliftDate?: string; priceUsdPerL: number; estLitres: number; estInvoiceUsd: number; invoiceNo: string; at: string; meteredLitres?: number; finalInvoiceUsd?: number; paid?: { at: string; amountUsd: number; proof: string }; /** a proof the client sent: NOT money in the bank until the owner checks and confirms */ proofReceived?: { at: string; amountUsd: number; proof: string } }
interface S { n: number; list: Booking[] }
const st = () => loadJson<S>("bookings", { n: 0, list: [] }), save = (s: S) => saveJson("bookings", s);
export const bookings = () => st().list, bookingFor = (quoteId: string) => st().list.find((b) => b.quoteId === quoteId);
export function logBooking(i: { quoteId: string; client: string; airport: string; upliftDate?: string; priceUsdPerL: number; litres: number }, now = new Date()): Booking {
  const s = st(), have = s.list.find((b) => b.quoteId === i.quoteId); if (have) return have;
  const n = ++s.n, b: Booking = { id: `B-${String(n).padStart(4, "0")}`, quoteId: i.quoteId, client: i.client, airport: i.airport, upliftDate: i.upliftDate, priceUsdPerL: i.priceUsdPerL, estLitres: i.litres, estInvoiceUsd: lineTotalUsd(i.priceUsdPerL, Math.round(i.litres)), invoiceNo: `INV-${i.quoteId}`, at: now.toISOString() };
  s.list.push(b); save(s); audit({ type: "booking_logged", id: b.id, quote: b.quoteId }); return b;
}
/** The fuel was metered: litres sold and the invoice follow the meter. */
export function setMetered(quoteId: string, litres: number): string {
  const s = st(), b = s.list.find((x) => x.quoteId === quoteId); recordMetered(quoteId, litres); if (!b) return "no booking for that quote"; b.meteredLitres = Math.round(litres); b.finalInvoiceUsd = lineTotalUsd(b.priceUsdPerL, b.meteredLitres); save(s);
  return `${b.invoiceNo}: ${b.meteredLitres.toLocaleString("en-US")} L metered x ${b.priceUsdPerL} = USD ${b.finalInvoiceUsd.toLocaleString("en-US")} (estimate was USD ${b.estInvoiceUsd.toLocaleString("en-US")}).`;
}
/** A client sent a payment proof that matches the invoice. Recorded as received, never as paid: a document can be forged. Only the owner, after checking the bank, logs the payment (logPaid). */
export function noteProof(quoteId: string, amountUsd: number, proof: string, now = new Date()): { ok: boolean; text: string } {
  const s = st(), b = s.list.find((x) => x.quoteId === quoteId); if (!b) return { ok: false, text: "no booking for that quote" }; if (b.paid) return { ok: false, text: "already logged as paid" };
  const due = b.finalInvoiceUsd ?? b.estInvoiceUsd, off = Math.abs(amountUsd - due) / due;
  if (off > 0.02) return { ok: false, text: `the amount ${amountUsd} does not match the invoice ${due} (${(off * 100).toFixed(1)}% off): held for the owner` };
  b.proofReceived = { at: now.toISOString(), amountUsd, proof: proof.slice(0, 200) }; save(s); audit({ type: "payment_proof_received", quote: quoteId, amount: amountUsd });
  return { ok: true, text: `Payment proof received for ${quoteId}: USD ${amountUsd.toLocaleString("en-US")} (invoice ${b.invoiceNo}). NOT verified: not logged as paid.` };
}
/** Payment proof: the amount must match the invoice (final if metered, else the estimate) within 2%, else it is held for the owner. */
export function logPaid(quoteId: string, amountUsd: number, proof: string, now = new Date()): { ok: boolean; text: string } {
  const s = st(), b = s.list.find((x) => x.quoteId === quoteId); if (!b) return { ok: false, text: "no booking for that quote" }; if (b.paid) return { ok: false, text: "already logged as paid" };
  const due = b.finalInvoiceUsd ?? b.estInvoiceUsd, off = Math.abs(amountUsd - due) / due;
  if (off > 0.02) return { ok: false, text: `the amount ${amountUsd} does not match the invoice ${due} (${(off * 100).toFixed(1)}% off): held for the owner` };
  const r = recordPaymentProof(quoteId, proof, amountUsd, now); if (r.startsWith("REFUSED")) return { ok: false, text: r };
  b.paid = { at: now.toISOString(), amountUsd, proof: proof.slice(0, 200) }; save(s); return { ok: true, text: r };
}
