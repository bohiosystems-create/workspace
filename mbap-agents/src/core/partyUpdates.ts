import { audit } from "./audit.js";
import { tellOwner } from "./ownerNotify.js";
import * as L from "./logistics.js";
import { withCostRef } from "./usage.js";
import { judgeParty } from "./replyJudge.js";

/**
 * A refueller, depot or handler on file wrote (email whose sender Microsoft verified, or WhatsApp from the number on file).
 * The AI judge (replyJudge.ts) says what the message reports and code checks it against the text, then fills it in on the job, so the owner does not have to type it:
 *  - the confirmed slot ("slot confirmed 21 Dec 14:30Z", "fuelling time: 1430Z")  -> the job becomes "confirmed",
 *  - the litres on the fuel delivery ticket ("delivered 8,012 L", "quantity delivered: 8012") -> the job becomes "fuelled".
 * Only when the message names one open job (its U- number or the aircraft registration, or the party has exactly one open job), and the litres are
 * plausible for that job. The owner is always told what was filled (and can correct it in tellus); anything else is passed on as before.
 */
const digits = (s: string) => s.replace(/\D/g, "");
export const partyByPhone = (phone: string) => { const d = digits(phone); return d.length >= 7 ? L.allParties().find((p) => p.phone && digits(p.phone) === d) : undefined; };
export const partiesByEmail = (addr: string) => L.allParties().filter((p) => p.email.trim().toLowerCase() === addr.trim().toLowerCase());

/** A release number written in the message (recorded with the slot; the owner checks it with them before relying on it). */
export const readRelease = (text: string): string | undefined => { const r = /\brelease\s*(?:no|number|ref(?:erence)?)?\.?\s*[:#]?\s*([A-Z0-9][A-Z0-9/-]{3,24})\b/i.exec(text)?.[1]; return r && /\d/.test(r) ? r : undefined; };

/** "20.12 10:30Z", "20 Dec 10:30Z", "1030Z on the 20th": the slot as a date and time in UTC, the year taken from the job's ETA. As written when it cannot be read for sure. */
export function normalizeSlot(raw: string, ref?: string, now = new Date()): string {
  const M = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"], t = raw.toLowerCase(), refD = ref && /^\d{4}-\d{2}-\d{2}/.test(ref) ? ref.slice(0, 10) : undefined;
  const tm = /(?<![\d.])(\d{1,2})[:h.]?(\d{2})\s*(?:z|utc|gmt)\b/.exec(t) ?? /(?<![\d.])(\d{1,2}):(\d{2})(?![\d.])/.exec(t); if (!tm || +tm[1] > 23 || +tm[2] > 59) return raw;
  const rest = t.replace(tm[0], " "); let day: number | undefined, mon: number | undefined, year: number | undefined;
  const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(rest), num = /(?<!\d)(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?!\d)/.exec(rest), wd = new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?\\s*(${M.join("|")})[a-z]*`).exec(rest) ?? null, wd2 = new RegExp(`(${M.join("|")})[a-z]*\\s*(\\d{1,2})(?!\\d)`).exec(rest);
  if (iso) { year = +iso[1]; mon = +iso[2]; day = +iso[3]; } else if (wd) { day = +wd[1]; mon = M.indexOf(wd[2]) + 1; } else if (wd2) { day = +wd2[2]; mon = M.indexOf(wd2[1]) + 1; } else if (num) { day = +num[1]; mon = +num[2]; if (num[3]) year = +num[3] < 100 ? 2000 + +num[3] : +num[3]; }
  else if (refD) { year = +refD.slice(0, 4); mon = +refD.slice(5, 7); day = +refD.slice(8, 10); } // only a time: the day of the ETA
  if (!day || !mon || mon > 12 || day > 31) return raw;
  year ??= refD ? +refD.slice(0, 4) : now.getUTCFullYear(); const p2 = (n: number) => String(n).padStart(2, "0");
  return `${year}-${p2(mon)}-${p2(day)} ${p2(+tm[1])}:${tm[2]} UTC`;
}
/** The one open job the message is about, among the jobs at the party's airports. */
function jobFor(icaos: string[], text: string): L.Job | undefined {
  const open = L.listJobs().filter((j) => (j.status === "coordinating" || j.status === "confirmed") && icaos.includes(j.airport));
  const named = open.filter((j) => new RegExp(`\\b${j.id}\\b`, "i").test(text) || (j.details.registration && new RegExp(`\\b${j.details.registration.replace(/-/g, "-?")}\\b`, "i").test(text)));
  if (named.length === 1) return named[0]; if (named.length > 1) return undefined;
  return open.length === 1 ? open[0] : undefined;
}

/** Returns true when something was filled in (the owner has then been told). */
export async function partyUpdate(parties: L.Party[], text: string, source: string, now = new Date()): Promise<boolean> {
  if (!parties.length) return false;
  const j = jobFor([...new Set(parties.map((p) => p.icao))], text); if (!j) return false;
  const a = await withCostRef(j.quoteId, () => judgeParty(text)), r = { ...a, release: readRelease(text) }; audit({ type: "party_judged", job: j.id, slot: !!a.slot, litres: a.litres ?? null, why: a.why }); if (!r.slot && !r.litres) return false; // the AI says what it is; code checks the slot is written there and the litres match
  const who = parties.find((p) => p.icao === j.airport)?.name ?? parties[0].name, done: string[] = [], expect = j.details.litres ?? j.quotedLitres;
  if (r.slot && j.status === "coordinating") { const x = await L.updateJob(j.id, { status: "confirmed", confirmedSlot: normalizeSlot(r.slot, j.details.eta, now), ...(r.release ? { releaseRef: r.release } : {}), from: who, note: `slot read from ${source}` }, "system", now); if (/is confirmed/.test(x)) done.push(`slot ${r.slot}${r.release ? `, release ${r.release} (check it with them before relying on it)` : ""}: ${j.id} is now confirmed`); }
  if (r.litres) {
    if (expect && (r.litres < expect * 0.5 || r.litres > expect * 1.2)) audit({ type: "party_litres_implausible", job: j.id, litres: r.litres, expected: expect });
    else { const x = await L.updateJob(j.id, { status: "fuelled", actualLitres: r.litres, deliveryDoc: source.slice(0, 80), from: who, note: `litres delivered read from ${source}` }, "system", now); if (/is fuelled/.test(x)) done.push(`${r.litres.toLocaleString("en-US")} litres delivered: ${j.id} is now fuelled and ready to invoice`); }
  }
  if (!done.length) return false;
  audit({ type: "party_update_applied", job: j.id, slot: !!r.slot, litres: r.litres ?? null });
  await tellOwner(`${j.id} updated from ${who}`, `${who} wrote (${source}) and this was filled in on ${j.id} (${j.details.registration ?? "?"} at ${j.airport}):\n${done.map((d) => `- ${d}`).join("\n")}\n\nIf it is wrong, correct it in tellus (Logistics).\n\nTheir words:\n\n${text.slice(0, 2500)}`, `party-update:${j.id}:${done.length}:${r.litres ?? r.slot}`).catch(() => undefined);
  return true;
}
