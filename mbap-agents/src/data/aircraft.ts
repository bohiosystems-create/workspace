import { loadJson, saveJson } from "../core/persist.js";

/** Where the owner's table and the quoting spec both list an aircraft, the HIGHER capacity is used (747-400: spec 216,846 L; G550 and CL604: owner's table). */
/** Full-tank capacity by aircraft: litres and US gallons, as given by the owner. The owner can change any row, or add one, from WhatsApp. */
export interface Tank { name: string; code: string; litres: number; usg: number; group: "private" | "cargo"; approx?: boolean }
const P = (name: string, code: string, litres: number, usg: number, approx = false): Tank => ({ name, code, litres, usg, group: "private", approx });
const C = (name: string, code: string, litres: number, usg: number, approx = false): Tank => ({ name, code, litres, usg, group: "cargo", approx });
export const DEFAULT_TANKS: Tank[] = [
  P("Citation CJ3+", "C25B", 2661, 703), P("Citation CJ4", "C25C", 3293, 870), P("Learjet 75", "LJ75", 3426, 905, true), P("Phenom 300", "E55P", 3055, 807, true), P("Pilatus PC-24", "PC24", 3363, 888),
  P("Challenger 350", "CL35", 8022, 2119, true), P("Challenger 600 series", "CL60", 11340, 2996, true), P("Citation X", "C750", 7371, 1947, true), P("Citation Sovereign", "C680", 6435, 1700), P("Citation Latitude", "C68A", 6435, 1700, true), P("Citation Longitude", "C700", 8250, 2179, true),
  P("Falcon 2000", "F2TH", 9446, 2495, true), P("Falcon 900", "F900", 10862, 2870, true), P("Falcon 6X", "FA6X", 19156, 5061, true), P("Falcon 7X", "FA7X", 18110, 4784, true), P("Falcon 8X", "FA8X", 19788, 5227, true),
  P("Gulfstream G450", "GLF4", 16542, 4370), P("Gulfstream G550", "GLF5", 23416, 6186, true), P("Gulfstream G600", "GA6C", 23500, 6208, true), P("Gulfstream G650", "GLF6", 25000, 6604, true), P("Gulfstream G650ER", "GLF6", 27375, 7232, true), P("Gulfstream G700", "GA7C", 28000, 7397, true),
  P("Global 5000", "GL5T", 22250, 5878, true), P("Global 6000", "GL6T", 25538, 6746, true), P("Global 7500", "GL7T", 29201, 7714, true), P("Global 8000", "GL8T", 32202, 8507), P("Embraer Legacy 650", "E35L", 11640, 3075), P("Embraer Legacy 600", "E135", 10266, 2712),
  C("Cessna 208B Caravan", "C208", 1257, 332), C("ATR 72-600F", "AT76", 6250, 1651, true), C("737-800 BCF/SF", "B738", 26022, 6875), C("757-200F", "B752", 42680, 11276), C("767-300F", "B763", 91370, 24140), C("A330-200F", "A332", 97530, 25765),
  C("MD-11F", "MD11", 146173, 38615), C("777F", "B77L", 181283, 47890), C("747-400F", "B744", 216846, 57285), C("747-8F", "B748", 226120, 59734), C("Antonov An-124", "A124", 262715, 69402),
];
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9+]/g, "");
export function tanks(): Tank[] { const o = loadJson<Record<string, Tank>>("aircraft-tanks", {}), base = DEFAULT_TANKS.filter((t) => !o[norm(t.name)]); return [...base, ...Object.values(o)]; }
/** Best match for what a client wrote: the type name or the ICAO type code. Several rows with one code (G650 and G650ER) need the name. */
export function findTank(text: string): Tank | null {
  const n = norm(text); if (n.length < 2) return null; const all = tanks();
  const exact = all.find((t) => norm(t.name) === n) ?? all.filter((t) => norm(t.code) === n).sort((a, b) => a.litres - b.litres)[0]; if (exact) return exact;
  return [...all].sort((a, b) => norm(b.name).length - norm(a.name).length).find((t) => n.includes(norm(t.name)) || norm(t.name).includes(n)) ?? null;
}
export function setTank(name: string, litres: number, usg?: number, group: "private" | "cargo" = "private"): string {
  if (!(litres >= 200 && litres <= 400_000)) return "REFUSED: litres must be between 200 and 400,000";
  const ex = findTank(name), o = loadJson<Record<string, Tank>>("aircraft-tanks", {}), nm = ex?.name ?? name.trim().slice(0, 60); if (!nm) return "REFUSED: name the aircraft";
  o[norm(nm)] = { name: nm, code: ex?.code ?? "", litres: Math.round(litres), usg: Math.round(usg ?? litres / 3.785411784), group: ex?.group ?? group }; saveJson("aircraft-tanks", o);
  return `${nm}: ${Math.round(litres).toLocaleString("en-US")} litres (${o[norm(nm)].usg.toLocaleString("en-US")} US gallons) saved.`;
}
