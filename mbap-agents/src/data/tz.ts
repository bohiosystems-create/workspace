import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAirport } from "./airports.js";

/**
 * Local time at an airport. First choice: the airport's IANA time zone (from its IATA code, database "airport-timezone", ~20,000 airports), so daylight saving and
 * zone changes are handled by the platform's own tz database at all times. If an airport has no IATA code or is not in that data, the old standard offset by ICAO prefix is used.
 * Refresh the data with `npm run tz:refresh`; the Node runtime's tz database updates with Node/OS updates.
 */
const here = dirname(fileURLToPath(import.meta.url));
const ZONES = JSON.parse(readFileSync(join(here, "airport-tz.json"), "utf8")) as Record<string, string>;
const OFFSETS: Record<string, number> = { DA: 1, DB: 1, DF: 0, DG: 0, DI: 0, DN: 1, DR: 1, DT: 1, DX: 0, FA: 2, FB: 2, FC: 1, FD: 2, FE: 1, FG: 1, FH: 0, FI: 4, FJ: 6, FK: 1, FL: 2, FM: 3, FN: 1, FO: 1, FP: 0, FQ: 2, FS: 4, FT: 1, FV: 2, FW: 2, FX: 2, FY: 2, FZ: 1, GA: 0, GB: 0, GC: 0, GE: 1, GF: 0, GG: 0, GL: 0, GM: 1, GO: 0, GQ: 0, GS: 0, GU: 0, GV: -1, HA: 3, HB: 2, HC: 3, HD: 3, HE: 2, HH: 3, HJ: 2, HK: 3, HL: 2, HR: 2, HS: 2, HT: 3, HU: 3, OM: 4, OO: 4, OB: 3, OK: 3, OE: 3, OT: 3, OI: 3.5, UA: 5, UT: 5, UC: 6, UD: 4, UG: 4 };
export const zoneOf = (icao?: string): string | undefined => { const i = icao && getAirport(icao.toUpperCase())?.iata; return i ? ZONES[i] : undefined; };
export const utcOffsetHours = (icao?: string): number => (icao ? OFFSETS[icao.toUpperCase().slice(0, 2)] ?? 0 : 0);
export function localDay(icao: string | undefined, now = new Date()): string {
  const z = zoneOf(icao); if (z) { try { return new Intl.DateTimeFormat("en-CA", { timeZone: z, year: "numeric", month: "2-digit", day: "2-digit" }).format(now); } catch { /* unknown zone name: fall through */ } }
  return new Date(now.getTime() + utcOffsetHours(icao) * 3_600_000).toISOString().slice(0, 10);
}
