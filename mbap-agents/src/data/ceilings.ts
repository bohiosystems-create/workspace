import { loadJson, saveJson } from "../core/persist.js";

/**
 * Government-set Jet A-1 prices and ceilings (USD per litre). A BINDING ceiling caps the price to the client; an advisory one only warns.
 * Nothing new is applied until the owner approves it: a ceiling from a supplier's reply or from the weekly web check is only a PROPOSAL.
 * Rows below are from the owner's reference of 5 Dec 2026; those the reference itself doubts are advisory until the owner confirms them.
 */
export interface Ceiling { icao: string; place: string; usdPerL: number; binding: boolean; note: string; /** who the figure came from and when it was approved */ approved?: string }
const C = (icao: string, place: string, usdPerL: number, note: string, binding = true): Ceiling => ({ icao, place, usdPerL, binding, note, approved: "owner reference 2026-12-05" });
const U = "unconfirmed: advisory until the owner confirms";
export const DEFAULT_CEILINGS: Ceiling[] = [
  C("DFFD", "Ouagadougou", 1.1507, `Burkina Faso order of 30 Apr 2026, 655.92 FCFA; a press report says 600 FCFA. ${U}`, false), C("DFOB", "Bobo-Dioulasso", 1.1507, `Burkina Faso order of 30 Apr 2026, 655.92 FCFA; a press report says 600 FCFA. ${U}`, false),
  C("FTTJ", "N'Djamena", 1.0175, "Chad order 580 FCFA, latest found; the refinery shutdown may lead to a revision"), C("FGSL", "Malabo", 1.0175, "Equatorial Guinea 580 FCFA, only figure found"), C("FGBT", "Bata", 1.0175, "Equatorial Guinea 580 FCFA, only figure found"),
  C("FCBB", "Brazzaville", 1.0526, `Congo ceiling 600 FCFA, old figure. ${U}`, false), C("FCPP", "Pointe-Noire", 1.0526, `Congo ceiling 600 FCFA, old figure. ${U}`, false),
  C("DXXX", "Lomé", 1.0797, `Togo 615.41 FCFA from Jan 2023, outdated. ${U}`, false),
  C("FLKK", "Lusaka", 1.7267, "Zambia ERB pump price Dec 2026, K36.64, includes 16% VAT; check the airfield price"), C("FLND", "Ndola", 1.7267, "Zambia ERB pump price Dec 2026"), C("FLLI", "Livingstone", 1.7267, "Zambia ERB pump price Dec 2026 (airfield price slightly higher)"), C("FLMF", "Mfuwe", 1.7267, "Zambia ERB pump price Dec 2026 (airfield price slightly higher)"),
  C("FWKI", "Lilongwe", 2.6367, "Malawi MERA maximum airfield price from 1 Aug 2026"), C("FWCL", "Blantyre", 2.5901, "Malawi MERA maximum airfield price from 1 Aug 2026"),
  C("HAAB", "Addis Ababa", 1.9873, "Ethiopia fixed retail price, 319.76 ETB from May 2026, latest found"),
  C("DNMM", "Lagos", 1.44, "Nigeria NMDPRA indicative band: advisory, marketers sell above it", false), C("DNAA", "Abuja", 1.4755, "Nigeria NMDPRA indicative band: advisory", false),
];
const KEY = "price-ceilings", PKEY = "ceiling-proposals";
export function ceilings(): Ceiling[] { const o = loadJson<Record<string, Ceiling | null>>(KEY, {}), base = DEFAULT_CEILINGS.filter((c) => !(c.icao in o)); return [...base, ...Object.values(o).filter((x): x is Ceiling => !!x)]; }
export const ceilingFor = (icao: string): Ceiling | undefined => ceilings().find((c) => c.icao === icao.toUpperCase());
/** Apply a ceiling. Only the owner (or an approved proposal) gets here. */
export function setCeiling(icao: string, usdPerL: number, binding = true, note = "set by the owner", place = "", approved = "owner"): string {
  const i = icao.trim().toUpperCase(); if (!/^[A-Z]{4}$/.test(i)) return "REFUSED: give the 4-letter ICAO code of the airport";
  if (!(usdPerL > 0.2 && usdPerL < 10)) return "REFUSED: the ceiling must be between 0.20 and 10 USD per litre"; const o = loadJson<Record<string, Ceiling | null>>(KEY, {});
  o[i] = { icao: i, place: place || ceilingFor(i)?.place || i, usdPerL: +usdPerL.toFixed(4), binding, note: note.slice(0, 240), approved }; saveJson(KEY, o);
  return `${i}: ${binding ? "regulated ceiling" : "advisory ceiling (warning only)"} ${usdPerL.toFixed(4)} USD/L saved.`;
}
export function removeCeiling(icao: string): string { const i = icao.trim().toUpperCase(), o = loadJson<Record<string, Ceiling | null>>(KEY, {}); o[i] = null; saveJson(KEY, o); return `${i}: no ceiling any more.`; }

export interface Proposal { id: string; icao: string; usdPerL: number; binding: boolean; source: string; note: string; at: string; status: "pending" | "approved" | "rejected"; current?: number }
const props = () => loadJson<{ n: number; list: Proposal[] }>(PKEY, { n: 0, list: [] });
export const proposals = (status?: Proposal["status"]) => props().list.filter((p) => !status || p.status === status);
/** A figure from a supplier or the web: recorded as a proposal only. Returns the proposal, or null if it equals what is already in force or is already pending. */
export function proposeCeiling(icao: string, usdPerL: number, source: string, note = "", binding = true, now = new Date()): Proposal | string {
  const i = icao.trim().toUpperCase(); if (!/^[A-Z]{4}$/.test(i)) return "REFUSED: give the 4-letter ICAO code"; if (!(usdPerL > 0.2 && usdPerL < 10)) return "REFUSED: the figure must be between 0.20 and 10 USD per litre"; if (source.trim().length < 3) return "REFUSED: say where the figure comes from (supplier, order, URL)";
  const cur = ceilingFor(i); if (cur && Math.abs(cur.usdPerL - usdPerL) / cur.usdPerL < 0.005 && cur.binding === binding) return "same as the ceiling already in force: nothing to propose";
  const s = props(); if (s.list.some((p) => p.status === "pending" && p.icao === i && Math.abs(p.usdPerL - usdPerL) < 0.0005)) return "this proposal is already waiting for the owner";
  const p: Proposal = { id: `C-${String(++s.n).padStart(4, "0")}`, icao: i, usdPerL: +usdPerL.toFixed(4), binding, source: source.trim().slice(0, 200), note: note.slice(0, 240), at: now.toISOString(), status: "pending", current: cur?.usdPerL }; s.list.push(p); saveJson(PKEY, s); return p;
}
export function decideProposal(id: string, approve: boolean): string {
  const s = props(), p = s.list.find((x) => x.id.toUpperCase() === id.trim().toUpperCase()); if (!p) return `no proposal ${id}`; if (p.status !== "pending") return `${p.id} was already ${p.status}`;
  p.status = approve ? "approved" : "rejected"; saveJson(PKEY, s);
  return approve ? `${p.id} approved. ${setCeiling(p.icao, p.usdPerL, p.binding, `${p.note ? p.note + "; " : ""}source: ${p.source}`, "", `owner approved ${p.id}`)}` : `${p.id} rejected: the ceiling in force at ${p.icao} is unchanged.`;
}
export const proposalText = (p: Proposal) => `${p.id}: ${p.icao}${ceilingFor(p.icao) ? ` (${ceilingFor(p.icao)!.place})` : ""} ${p.binding ? "ceiling" : "advisory price"} ${p.usdPerL.toFixed(4)} USD/L${p.current ? `, currently ${p.current.toFixed(4)}` : ", none today"}. Source: ${p.source}.${p.note ? " " + p.note : ""} Reply "approve ${p.id}" or "reject ${p.id}".`;
