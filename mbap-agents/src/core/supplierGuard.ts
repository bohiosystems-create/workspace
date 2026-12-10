import { loadJson } from "./persist.js";
import { prelaunch, testModeAddress } from "./prelaunch.js";
import { audit } from "./audit.js";

/**
 * No real supplier, depot, refueller or handler is ever written to because of a TEST quote, or because of any quote while PRELAUNCH=1.
 * A test quote: company "TEST", or request text starting with "TEST". Revisions copy both, so they stay tests.
 * Covers the automatic supplier search (sourcing enquiries), logistics messages to airport parties and procurement messages tied to a quote.
 * The owner's own procurement work that is not tied to a quote is not affected.
 * One exception, for testing the full loop: TEST_SUPPLIERS lists the owner's own mock supplier addresses. Mail about a TEST quote may go to
 * those exact addresses (and only those), so the owner can play the supplier or refueller. Real quotes are never affected by the list.
 */
type QLike = { id: string; contact?: { company?: string }; requestText?: string; revisionOf?: string; test?: boolean };
/** A test quote: made in test mode (q.test), or marked TEST by hand. Revisions copy the flag. */
export const isTestQuote = (q?: QLike | null): boolean => !!q && (!!q.test || /^\s*test\s*$/i.test(q.contact?.company ?? "") || /^\s*TEST\b/.test(q.requestText ?? ""));
/** The owner's own mock supplier addresses (TEST_SUPPLIERS), allowed for TEST quotes only. */
export const testSupplier = (to?: string) => !!to && (process.env.TEST_SUPPLIERS ?? "").toLowerCase().split(/[\s,;]+/).filter(Boolean).includes(to.trim().toLowerCase());
const quote = (id?: string) => (id ? loadJson<{ quotes: QLike[] }>("quotes", { quotes: [] }).quotes.find((q) => q.id === id) : undefined);
/** Why supplier mail for this quote must not go out, or null when it may. */
export function supplierMailBlocked(quoteId?: string, to?: string): string | null {
  if (!quoteId) return null;
  if (prelaunch()) return testModeAddress(to) ? null : "prelaunch"; // test mode: the owner's own addresses only
  if (isTestQuote(quote(quoteId))) return testSupplier(to) || testModeAddress(to) ? null : "test quote";
  return null;
}
export function blockSupplierMail(quoteId: string | undefined, what: string, to: string): boolean {
  const why = supplierMailBlocked(quoteId, to); if (!why) return false;
  audit({ type: "supplier_mail_blocked", quote: quoteId, what, to: to.slice(0, 80), why }); return true;
}
