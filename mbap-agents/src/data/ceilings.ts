import { loadJson, saveJson } from "../core/persist.js";

/** Government-set Jet A-1 prices and ceilings (USD per litre), from the owner's reference of 5 Dec 2026. A binding ceiling caps the price to the client; an advisory one only warns. The owner can change any row from WhatsApp. */
export interface Ceiling { icao: string; place: string; usdPerL: number; binding: boolean; note: string }
const C = (icao: string, place: string, usdPerL: number, note: string, binding = true): Ceiling => ({ icao, place, usdPerL, binding, note });
export const DEFAULT_CEILINGS: Ceiling[] = [
  C("DFFD", "Ouagadougou", 1.1507, "Burkina Faso order of 30 Apr 2026, 655.92 FCFA; a press report says 600 FCFA, confirm which applies to international flights"), C("DFOB", "Bobo-Dioulasso", 1.1507, "Burkina Faso order of 30 Apr 2026, 655.92 FCFA; a press report says 600 FCFA, confirm"),
  C("FTTJ", "N'Djamena", 1.0175, "Chad order 580 FCFA, latest found; the refinery shutdown may lead to a revision"), C("FGSL", "Malabo", 1.0175, "Equatorial Guinea 580 FCFA, only figure found"), C("FGBT", "Bata", 1.0175, "Equatorial Guinea 580 FCFA, only figure found"),
  C("FCBB", "Brazzaville", 1.0526, "Congo ceiling 600 FCFA, old figure: get the current order from the supplier"), C("FCPP", "Pointe-Noire", 1.0526, "Congo ceiling 600 FCFA, old figure: get the current order from the supplier"),
  C("DXXX", "Lomé", 1.0797, "Togo 615.41 FCFA from Jan 2023, outdated: Jet A-1 may no longer be fixed. Verify"),
  C("FLKK", "Lusaka", 1.7267, "Zambia ERB pump price Dec 2026, K36.64, includes 16% VAT; check the airfield price"), C("FLND", "Ndola", 1.7267, "Zambia ERB pump price Dec 2026"), C("FLLI", "Livingstone", 1.7267, "Zambia ERB pump price Dec 2026 (airfield price is slightly higher)"), C("FLMF", "Mfuwe", 1.7267, "Zambia ERB pump price Dec 2026 (airfield price is slightly higher)"),
  C("FWKI", "Lilongwe", 2.6367, "Malawi MERA maximum airfield price from 1 Aug 2026"), C("FWCL", "Blantyre", 2.5901, "Malawi MERA maximum airfield price from 1 Aug 2026"),
  C("HAAB", "Addis Ababa", 1.9873, "Ethiopia fixed retail price, 319.76 ETB from May 2026, latest found"),
  C("DNMM", "Lagos", 1.44, "Nigeria NMDPRA indicative band: advisory, marketers sell above it", false), C("DNAA", "Abuja", 1.4755, "Nigeria NMDPRA indicative band: advisory", false),
];
const KEY = "price-ceilings";
export function ceilings(): Ceiling[] { const o = loadJson<Record<string, Ceiling | null>>(KEY, {}), base = DEFAULT_CEILINGS.filter((c) => !(c.icao in o)); return [...base, ...Object.values(o).filter((x): x is Ceiling => !!x)]; }
export const ceilingFor = (icao: string): Ceiling | undefined => ceilings().find((c) => c.icao === icao.toUpperCase());
export function setCeiling(icao: string, usdPerL: number, binding = true, note = "set by the owner", place = ""): string {
  const i = icao.trim().toUpperCase(); if (!/^[A-Z]{4}$/.test(i)) return "REFUSED: give the 4-letter ICAO code of the airport";
  if (!(usdPerL > 0.2 && usdPerL < 10)) return "REFUSED: the ceiling must be between 0.20 and 10 USD per litre"; const o = loadJson<Record<string, Ceiling | null>>(KEY, {});
  o[i] = { icao: i, place: place || ceilingFor(i)?.place || i, usdPerL: +usdPerL.toFixed(4), binding, note: note.slice(0, 200) }; saveJson(KEY, o);
  return `${i}: ${binding ? "regulated ceiling" : "advisory ceiling (warning only)"} ${usdPerL.toFixed(4)} USD/L saved.`;
}
export function removeCeiling(icao: string): string { const i = icao.trim().toUpperCase(), o = loadJson<Record<string, Ceiling | null>>(KEY, {}); o[i] = null; saveJson(KEY, o); return `${i}: no ceiling any more.`; }
