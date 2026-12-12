import { airportFromText, scanQuantities, resolveDate, scanAircraft, scanRegistration } from "./extract.js";

/** Fields left out, read from the client's own words: only when the text gives exactly one clear answer. */
export function fillFromText(text: string | undefined, f: { airport?: string; litres?: number; upliftDate?: string; aircraft?: string; registration?: string }, now = new Date()): { airport?: string; litres?: number; upliftDate?: string; aircraft?: string; registration?: string; airportQuestion?: string } {
  if (!text) return f; const out = { ...f };
  { const a = airportFromText(text, out.airport); // the client's words decide: a given airport is kept only when the words do not leave it open
    if (a.question) { out.airport = undefined; (out as any).airportQuestion = a.question; } else if (!out.airport && a.icao) out.airport = a.icao; }
  if (!out.aircraft) out.aircraft = scanAircraft(text);
  if (!out.registration) out.registration = scanRegistration(text);
  if (out.litres === undefined) { const l = [...new Set(scanQuantities(text).filter((x) => x.litres && x.trust === "proven").map((x) => x.litres!))]; if (l.length === 1) out.litres = l[0]; }
  if (!out.upliftDate) { const d = [...new Set(text.split(/\n/).map((x) => /^\s*(?:uplift\s*)?date\s*[:\-]\s*(.+)$/i.exec(x)?.[1]).filter(Boolean).map((x) => resolveDate(x!, now)).filter((r) => r?.iso && r.trust === "proven").map((r) => r!.iso!))]; if (d.length === 1) out.upliftDate = d[0]; }
  if (!out.upliftDate) { const M = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?"; const re = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${M})\\b(?:\\s+(\\d{4}))?|\\b(${M})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, "gi");
    const d = [...new Set([...text.matchAll(re)].map((m) => resolveDate(m[1] ? `${m[1]} ${m[2]}${m[3] ? " " + m[3] : ""}` : `${m[5]} ${m[4]}${m[6] ? " " + m[6] : ""}`, now)).filter((r) => r?.iso).map((r) => r!.iso!))]; if (d.length === 1) out.upliftDate = d[0]; } // "21 December", "the 21st of Dec", "December 21": one date only
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined));
}
