import { loadJson, saveJson } from "../core/persist.js";

/** Jet A-1 density (kg per litre at the airport's reference temperature) as stated by the supplier there. Without it, nothing is quoted by weight. */
export interface Density { icao: string; kgPerL: number; source: string; at: string }
export const LB_PER_KG = 1 / 0.45359237;
const KEY = "densities";
export const densityAt = (icao: string): Density | undefined => loadJson<Record<string, Density>>(KEY, {})[icao.toUpperCase()];
export function recordDensity(icao: string, kgPerL: number, source: string, now = new Date()): string {
  const i = icao.trim().toUpperCase(); if (!/^[A-Z]{4}$/.test(i)) return "REFUSED: give the 4-letter ICAO code";
  if (!(kgPerL >= 0.775 && kgPerL <= 0.84)) return "REFUSED: Jet A-1 density is 0.775 to 0.840 kg per litre; check the figure (kg per litre, not kg per m3)";
  if (source.trim().length < 3) return "REFUSED: say which supplier gave the density"; const o = loadJson<Record<string, Density>>(KEY, {}); o[i] = { icao: i, kgPerL: +kgPerL.toFixed(4), source: source.trim().slice(0, 80), at: now.toISOString().slice(0, 10) }; saveJson(KEY, o);
  return `${i}: density ${kgPerL.toFixed(4)} kg/L from ${source.trim()} saved.`;
}
export const litresFromMass = (value: number, unit: "kg" | "lb", kgPerL: number) => Math.round((unit === "kg" ? value : value * 0.45359237) / kgPerL);
