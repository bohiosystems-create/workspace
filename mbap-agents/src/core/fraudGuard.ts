import { loadJson } from "./persist.js";
import { ownerMailbox } from "./outreach.js";

/**
 * Code checks for the usual fuel-trade frauds. They never act on their own: they withhold or warn, and the owner decides.
 *  - lookalike domains: a sender whose domain is one or two letters away from ours or from a supplier's or client's we know (mbapenergy.co, rnbapenergy.com)
 *  - bank-detail changes: "our bank details have changed", "new account", "pay to this IBAN" in any mail
 *  - broker scams: the words of the classic Jet A-1 / JP54 brokerage scam (ICPO, LOI, SGS, dip test, TSR, POP, SBLC, MT per month)
 *  - fake fuel releases: "fuel release" or "release note" from a sender who is not a refueller or depot on file
 */
const ours = () => [ownerMailbox(), ...(process.env.REPORT_TO ?? "").split(","), process.env.QUOTE_MAILBOX, process.env.MAIL_SENDER, process.env.INSTINCT_MAILBOX, "rfq@mbapenergy.com"].map((x) => x?.split("@")[1]?.toLowerCase()).filter(Boolean) as string[];
const PUBLIC = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|aol|proton|protonmail|pm|gmx|mail|yandex|zoho)\.[a-z.]+$/i;
const domainOf = (a: string) => a.trim().toLowerCase().split("@")[1] ?? "";
/** Domains someone would imitate to steal money: ours, the owner's, suppliers', refuellers' and depots'. */
export function knownDomains(): Set<string> {
  const out = new Set(ours());
  const p = loadJson<any>("procurement", {}), l = loadJson<any>("logistics", {}); // not clients' domains: two real clients can have similar names
  for (const x of [...(p.suppliers ?? []), ...(l.parties ?? [])]) { const d = domainOf(x.email ?? ""); if (d) out.add(d); }
  return new Set([...out].filter((d) => !PUBLIC.test(d)));
}
function lev(a: string, b: string): number { const m = a.length, n = b.length; if (Math.abs(m - n) > 2) return 9; let prev = Array.from({ length: n + 1 }, (_, j) => j); for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; } return prev[n]; }
const skeleton = (d: string) => d.replace(/rn/g, "m").replace(/vv/g, "w").replace(/[0o]/g, "o").replace(/[1il|]/g, "l").replace(/-/g, "");
const label = (d: string) => d.split(".").slice(0, -1).join(".") || d;
/** Is this one of our own domains (or the owner's)? Imitating us is always withheld. */
export const isOurDomain = (d: string) => ours().includes(d.toLowerCase());
/** Money talk: what a lookalike sender needs to steal (bank, invoice, payment, transfer). */
export const moneyWords = (t: string) => BANK.test(t) || /\b(invoice|payment|pay|paid|remit\w*|wire|transfer|iban|swift|bank|account details|proforma|pro-forma|deposit|prepay\w*)\b/i.test(t);
/** The known domain this sender is imitating, if any (exact matches are fine). */
export function lookalikeOf(addr: string, known = knownDomains()): string | null {
  const d = domainOf(addr); if (!d || known.has(d) || PUBLIC.test(d)) return null;
  for (const k of known) {
    if (label(d) === label(k)) return k; // same name, other ending: mbapenergy.co, mbapenergy.net
    if (skeleton(d) === skeleton(k)) return k; // rnbapenergy.com, mbap-energy.com
    const a = label(d), b = label(k); if (b.length >= 6 && lev(a, b) <= (b.length >= 10 ? 2 : 1)) return k; // one or two letters off
    if (b.length >= 6 && a.includes(b)) return k; // mbapenergy-payments.com
  }
  return null;
}
const BANK = /\b(new|updated?|changed?|different|revised)\b[^.\n]{0,40}\b(bank|account|iban|swift|beneficiary|remittance|payment)\b[^.\n]{0,30}\b(details?|number|information|instructions?|account)?|\b(bank|account|payment)\s+(details|instructions)\s+(have|has)\s+(changed|been\s+updated)|\bpay(ment)?\s+(in)?to\s+(this|our new|the following|a new)\s+(account|iban)/i;
export const bankChangeWords = (t: string) => BANK.test(t);
const BROKER: [RegExp, string][] = [[/\bICPO\b/i, "ICPO"], [/\bLOI\b/, "LOI"], [/\bSBLC\b|\bstand-?by letter of credit\b/i, "SBLC"], [/\bdip[- ]test\b/i, "dip test"], [/\bTSR\b|\btank storage receipt\b/i, "tank storage receipt"], [/\bPOP\b|\bproof of product\b/i, "proof of product"], [/\bSGS\b/, "SGS inspection"], [/\bJP-?54\b/i, "JP54"], [/\bD2\b|\bEN590\b/i, "D2 / EN590"], [/\b(\d[\d,.]*)\s*(k|million)?\s*(mt|metric tons?|bbl|barrels)\s*(per|\/|a)\s*month\b/i, "huge monthly volume"], [/\bmandate\b|\bseller'?s mandate\b|\bbuyer'?s mandate\b/i, "mandate"], [/\bR\/?Port\b|\bROTTERDAM\b.*\bHOUSTON\b/i, "Rotterdam/Houston tank"], [/\bNCNDA\b|\bIMFPA\b/i, "NCNDA / IMFPA"]];
/** Which scam words appear. Two or more is the classic brokerage scam. */
export const brokerSigns = (t: string) => BROKER.filter(([r]) => r.test(t)).map(([, n]) => n);
export const looksLikeBrokerScam = (t: string) => brokerSigns(t).length >= 2;
const RELEASE = /\b(fuel|uplift|depot)\s+release\b|\brelease\s+(note|number|code|confirmation)\b|\bfuel\s+(order|ticket)\s+(number|no\.?|confirmed)\b/i;
export const releaseWords = (t: string) => RELEASE.test(t);
