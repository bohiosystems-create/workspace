/**
 * House rule: we never say who our suppliers are, to anyone but the owner, for any reason.
 *
 * Every outbound path (email, SMS, WhatsApp, messages queued for Instinct, the /api/v1 views) runs its text through
 * withholdSuppliers() just before it leaves. Anything that identifies a supplier we know (its name, its contact's full name,
 * its email address, its own email domain or its phone number) is replaced. A supplier may see its own details in mail
 * addressed to it, never another supplier's. The owner is told each time something is removed.
 *
 * Suppliers are read straight from the stored data (procurement, sourcing, logistics refuellers and depots), so the list is
 * always current and this module imports nothing that sends.
 */
import { audit } from "./audit.js";
import { loadJson } from "./persist.js";
import { getSettings } from "./settings.js";

export const NAME_MASK = "our fuel partner";
export const DETAIL_MASK = "[withheld]";

interface Ident { names: string[]; cores: string[]; emails: string[]; domains: string[]; phones: string[] }
type Rec = { name?: string; contactName?: string; email?: string; phone?: string; role?: string };

const PUBLIC_MAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|proton|protonmail|pm|gmx|mail|yandex|zoho|rocketmail)\.[a-z.]+$/i;
// words that say what a company does, not who it is: dropped to find the distinctive part of a name ("Kilimanjaro Aviation Fuels Ltd" -> "Kilimanjaro")
const GENERIC = new Set("the and of & co company corp corporation inc incorporated ltd limited llc plc sa sarl sas ag gmbh bv nv fze fzco fzc dmcc pty pvt group holding holdings international intl global aviation aero air airport airports fuel fuels fuelling fueling energy energies oil oils gas petroleum petroleums petrol services service supply supplies trading trader traders depot depots storage terminal terminals into plane into-plane refuelling refueling refuellers bunkering marketing marketers distribution distributors logistics solutions africa african east west north south central".split(" "));
// short ordinary words a distinctive part must not be, or our own wording would be blanked out
const COMMON = new Set("total quote price prices jet star sky express first united royal delta alpha eagle falcon victory national general prime premier best gold golden sun blue green red white black new city star".split(" "));

const digitsOf = (s: string) => s.replace(/\D/g, "");
const phoneKey = (s?: string) => { const d = digitsOf(s ?? ""); return d.length >= 7 ? d.slice(-9) : undefined; };
const domainOf = (e?: string) => { const d = e?.split("@")[1]?.trim().toLowerCase(); return d && !PUBLIC_MAIL.test(d) && !/mbap/i.test(d) ? d : undefined; };

function ident(r: Rec): Ident {
  const names: string[] = [], cores: string[] = [], n = r.name?.trim();
  if (n && n.length >= 3 && !/\bm\.?b\.?a\.?p\b/i.test(n)) {
    names.push(n);
    const core = n.split(/[\s,.()\-/]+/).filter((w) => w && !GENERIC.has(w.toLowerCase())).join(" ");
    // the distinctive part alone ("Kilimanjaro") only as written, capitalised: "Unknown Traders" must not blank the word "unknown"
    if (core && core !== n && core.length >= 4 && !COMMON.has(core.toLowerCase())) (core.includes(" ") ? names : cores).push(core);
  }
  const c = r.contactName?.trim(); if (c && c.includes(" ") && c.length >= 5) names.push(c);
  return { names, cores, emails: r.email ? [r.email.trim().toLowerCase()] : [], domains: [domainOf(r.email)].filter((x): x is string => !!x), phones: [phoneKey(r.phone)].filter((x): x is string => !!x) };
}

/** Everyone we buy fuel or into-plane service from, or have asked for a price. */
export function supplierIdentities(): Ident[] {
  const recs: Rec[] = [];
  const p = loadJson<{ suppliers?: Rec[] }>("procurement", {}); recs.push(...(p.suppliers ?? []));
  const s = loadJson<{ cases?: { outreaches?: Rec[] }[] }>("sourcing", {}); for (const c of s.cases ?? []) recs.push(...(c.outreaches ?? []));
  const l = loadJson<{ parties?: Rec[]; jobs?: { refuellerContact?: string }[] }>("logistics", {});
  recs.push(...(l.parties ?? []).filter((x) => x.role === "refueller" || x.role === "depot"));
  // the refueller's on-site contact the owner typed in: any phone number in it
  for (const j of l.jobs ?? []) for (const m of (j.refuellerContact ?? "").match(/\+?\d[\d\s().\-]{5,}\d/g) ?? []) recs.push({ phone: m });
  return recs.map(ident).filter((i) => i.names.length || i.cores.length || i.emails.length || i.domains.length || i.phones.length);
}

const list = (v?: string) => (v ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
/** The owner may see everything. */
export function isOwnerRecipient(to: string): boolean {
  const t = to.trim().toLowerCase(); if (!t) return false;
  if (t.includes("@")) return [getSettings().ownerEmail, process.env.REPORT_TO, process.env.OWNER_MAILBOX, process.env.OWNER_ALIASES].flatMap(list).includes(t); // the same owner addresses the owner lane accepts (aliases included)
  const d = digitsOf(t); return !!d && [...list(process.env.OWNER_WHATSAPP), ...list(process.env.OWNER_PHONE)].map(digitsOf).includes(d);
}
/** The supplier the message is addressed to: it may read its own details. */
const isOwn = (i: Ident, to: string) => { const t = to.trim().toLowerCase(), d = domainOf(t), k = phoneKey(t); return i.emails.includes(t) || (!!d && i.domains.includes(d)) || (!t.includes("@") && !!k && i.phones.includes(k)); };

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const word = (s: string, flags = "giu") => new RegExp(`(?<![\\p{L}\\p{N}@.])${esc(s).replace(/\s+/g, "\\s+")}(?![\\p{L}\\p{N}])`, flags);

/** Remove supplier identity from text bound for `to`. Returns the cleaned text and what was removed (empty when nothing was). */
export function withholdSuppliers(text: string, to: string): { text: string; removed: string[] } {
  if (!text || isOwnerRecipient(to)) return { text, removed: [] };
  const ids = supplierIdentities().filter((i) => !isOwn(i, to)); if (!ids.length) return { text, removed: [] };
  let out = text; const removed = new Set<string>();
  const sub = (re: RegExp, mask: string, label: string) => { out = out.replace(re, () => { removed.add(label); return mask; }); };
  for (const i of ids) for (const e of i.emails) sub(new RegExp(esc(e), "gi"), DETAIL_MASK, "email address");
  for (const i of ids) for (const d of i.domains) sub(new RegExp(`(?<![\\p{L}\\p{N}.-])(?:https?://)?(?:[a-z0-9-]+\\.)*${esc(d)}(?![\\p{L}\\p{N}-])`, "giu"), DETAIL_MASK, "web or email domain");
  // longest names first, so "Kilimanjaro Aviation Fuels" goes before "Kilimanjaro"
  for (const n of ids.flatMap((i) => i.names).sort((a, b) => b.length - a.length)) sub(word(n), NAME_MASK, "name");
  for (const n of ids.flatMap((i) => i.cores)) sub(word(n, "gu"), NAME_MASK, "name");
  const keys = new Set(ids.flatMap((i) => i.phones));
  if (keys.size) out = out.replace(/\+?\d[\d\s().\-]{5,}\d/g, (m) => { const k = phoneKey(m); if (k && keys.has(k)) { removed.add("phone number"); return DETAIL_MASK; } return m; });
  return { text: out, removed: [...removed] };
}

/**
 * withholdSuppliers() for a message about to leave. Records it and tells the owner when something was removed.
 * `quiet` only records (for views that are read again and again).
 */
export function scrubOutbound(text: string, to: string, where: string, quiet = false): string {
  const r = withholdSuppliers(text, to); if (!r.removed.length) return text;
  audit({ type: "supplier_identity_withheld", where, to: to.slice(0, 80), removed: r.removed.join(", ") });
  if (!quiet) {
    const owner = [getSettings().ownerEmail, process.env.OWNER_MAILBOX, process.env.REPORT_TO].flatMap(list)[0];
    if (owner) void import("./mail.js").then((m) => m.sendMail({ to: owner, subject: `Withheld: supplier details removed from a message to ${to.slice(0, 60)}`, body: `House rule: we never say who our suppliers are. A message going out by ${where} to ${to} mentioned a supplier (${r.removed.join(", ")}). That text was replaced with "${NAME_MASK}" or "${DETAIL_MASK}" and the message went out.\n\nWhat went out:\n\n${r.text.slice(0, 3000)}`, kind: "report", ref: "supplier-secrecy", gate: { audience: "owner" } })).catch((e) => audit({ type: "supplier_secrecy_alert_failed", error: String(e).slice(0, 100) }));
  }
  return r.text;
}
