import { loadJson } from "./persist.js";
import { prelaunch } from "./prelaunch.js";
import { audit } from "./audit.js";

/**
 * No real supplier, depot, refueller or handler is ever written to because of a TEST quote, or because of any quote while PRELAUNCH=1.
 * A test quote: company "TEST", or request text starting with "TEST". Revisions copy both, so they stay tests.
 * Covers the automatic supplier search (sourcing enquiries), logistics messages to airport parties and procurement messages tied to a quote.
 * The owner's own procurement work that is not tied to a quote is not affected.
 */
type QLike = { id: string; contact?: { company?: string }; requestText?: string; revisionOf?: string };
export const isTestQuote = (q?: QLike | null): boolean => !!q && (/^\s*test\s*$/i.test(q.contact?.company ?? "") || /^\s*TEST\b/.test(q.requestText ?? ""));
const quote = (id?: string) => (id ? loadJson<{ quotes: QLike[] }>("quotes", { quotes: [] }).quotes.find((q) => q.id === id) : undefined);
/** Why supplier mail for this quote must not go out, or null when it may. */
export function supplierMailBlocked(quoteId?: string): string | null {
  if (!quoteId) return null;
  if (isTestQuote(quote(quoteId))) return "test quote";
  if (prelaunch()) return "prelaunch";
  return null;
}
export function blockSupplierMail(quoteId: string | undefined, what: string, to: string): boolean {
  const why = supplierMailBlocked(quoteId); if (!why) return false;
  audit({ type: "supplier_mail_blocked", quote: quoteId, what, to: to.slice(0, 80), why }); return true;
}
