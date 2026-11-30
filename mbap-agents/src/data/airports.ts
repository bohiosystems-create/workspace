import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export interface Airport { icao: string; iata: string | null; name: string }

const here = dirname(fileURLToPath(import.meta.url));
const raw = JSON.parse(readFileSync(join(here, "airports.json"), "utf8")) as { source: string; fetched: string; count: number; airports: Airport[] };

export const airportMeta = { source: raw.source, fetched: raw.fetched, count: raw.count };
const byIcao = new Map(raw.airports.map((a) => [a.icao, a]));
const byIata = new Map(raw.airports.filter((a) => a.iata).map((a) => [a.iata!, a]));
// NFD strips accents, but ð þ ø æ ł đ ß ı do not decompose, so transliterate them explicitly.
const TRANSLIT: Record<string, string> = { ð: "d", þ: "th", ø: "o", æ: "ae", œ: "oe", ł: "l", đ: "d", ß: "ss", ı: "i" };
const fold = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[ðþøæœłđßı]/g, (c) => TRANSLIT[c]);
const searchable = raw.airports.map((a) => ({ a, hay: fold(`${a.name} ${a.icao} ${a.iata ?? ""}`) }));

/** ICAO location indicators start with a letter that identifies a world region. Region only, not country. */
const REGION: Record<string, string> = {
  A: "South-West Pacific", B: "Greenland, Iceland, Kosovo", C: "Canada", D: "West Africa (south/east of Sahel belt)", E: "Northern Europe",
  F: "Central & Southern Africa", G: "West Africa (northwest)", H: "East & North-East Africa", K: "United States (contiguous)",
  L: "Southern Europe, Israel, Turkey", M: "Central America, Mexico, Caribbean (part)", N: "South Pacific", O: "Middle East, Pakistan, Afghanistan",
  P: "North Pacific (incl. Alaska, Hawaii)", R: "Far East (Japan, Korea, Philippines, Taiwan)", S: "South America", T: "Caribbean",
  U: "Russia & CIS", V: "South & South-East Asia (mainland)", W: "Maritime South-East Asia", Y: "Australia", Z: "China & Mongolia",
};
export const regionOf = (icao: string) => REGION[icao[0]?.toUpperCase()] ?? "Unknown";

export function getAirport(code: string): Airport | undefined {
  const c = code.trim().toUpperCase();
  return byIcao.get(c) ?? byIata.get(c);
}

export function searchAirports(query: string, limit = 8): Airport[] {
  const exact = getAirport(query);
  if (exact) return [exact];
  const terms = fold(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  return searchable.filter((s) => terms.every((t) => s.hay.includes(t))).slice(0, limit).map((s) => s.a);
}

export function airportsByPrefix(prefix: string, limit = 60) {
  const p = prefix.trim().toUpperCase();
  const all = raw.airports.filter((a) => a.icao.startsWith(p));
  return { prefix: p, total: all.length, shown: Math.min(limit, all.length), airports: all.slice(0, limit), icaoRegion: regionOf(p + "A") };
}
