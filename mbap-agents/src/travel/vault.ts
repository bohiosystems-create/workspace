import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { loadJson, saveJson, DATA_DIR } from "../core/persist.js";

/** Traveler profiles. Everyday details are stored as JSON; PASSPORT numbers live only in an AES-256-GCM encrypted file (key: PA_VAULT_KEY),
 *  are entered with `npm run travel:passport` (never through chat, so they never reach an LLM), and are merged into bookings by code. */
export type Title = "mr" | "ms" | "mrs" | "miss" | "dr";
export interface Prefs { homeAirport?: string; cabin?: string; seat?: string; preferredAirlines?: string[]; avoidAirlines?: string[]; hotelMinStars?: number; hotelNotes?: string; loyalty?: { programme: string; number: string }[]; dietary?: string; budgetNote?: string; notes?: string }
export interface Traveler { key: string; title: Title; gender: "m" | "f"; givenName: string; familyName: string; bornOn: string; email: string; phone: string; nationality?: string; prefs: Prefs }
const profiles = () => loadJson<Record<string, Traveler>>("travelers", {});
export const keyOf = (name: string) => name.trim().toLowerCase();
export const getTraveler = (name: string): Traveler | undefined => profiles()[keyOf(name)];
export const allTravelers = () => Object.values(profiles());
export function saveTraveler(t: Omit<Traveler, "key" | "prefs"> & { prefs?: Prefs }) { const all = profiles(), k = keyOf(t.givenName + " " + t.familyName); all[k] = { ...t, key: k, prefs: { ...(all[k]?.prefs ?? {}), ...(t.prefs ?? {}) } }; saveJson("travelers", all); return all[k]; }
export function setPrefs(name: string, prefs: Prefs) { const all = profiles(), t = all[keyOf(name)]; if (!t) return false; t.prefs = { ...t.prefs, ...prefs }; saveJson("travelers", all); return true; }
export function missingForFlight(t: Traveler): string[] { return (["givenName", "familyName", "bornOn", "email", "phone", "title", "gender"] as const).filter((f) => !t[f]); }

export interface Passport { number: string; expiresOn: string; countryCode: string }
const FILE = () => `${DATA_DIR()}/travel-vault.enc`;
export const vaultEnabled = () => !!process.env.PA_VAULT_KEY && process.env.PA_VAULT_KEY.length >= 16;
const keyFor = (salt: Buffer) => scryptSync(process.env.PA_VAULT_KEY!, salt, 32);
function readVault(): Record<string, Passport> {
  if (!vaultEnabled() || !existsSync(FILE())) return {};
  const f = JSON.parse(readFileSync(FILE(), "utf8")), d = createDecipheriv("aes-256-gcm", keyFor(Buffer.from(f.salt, "base64")), Buffer.from(f.iv, "base64"));
  d.setAuthTag(Buffer.from(f.tag, "base64")); return JSON.parse(Buffer.concat([d.update(Buffer.from(f.data, "base64")), d.final()]).toString("utf8"));
}
export function savePassport(travelerName: string, p: Passport) {
  if (!vaultEnabled()) throw new Error("Set PA_VAULT_KEY (16+ characters) before storing passport details");
  const all = readVault(); all[keyOf(travelerName)] = p;
  const salt = randomBytes(16), iv = randomBytes(12), c = createCipheriv("aes-256-gcm", keyFor(salt), iv);
  const data = Buffer.concat([c.update(JSON.stringify(all), "utf8"), c.final()]);
  mkdirSync(DATA_DIR(), { recursive: true });
  writeFileSync(FILE(), JSON.stringify({ salt: salt.toString("base64"), iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") }), { mode: 0o600 });
}
export const getPassport = (travelerName: string): Passport | undefined => readVault()[keyOf(travelerName)];
/** Safe for the model to see: never the number. */
export const passportStatus = (travelerName: string) => { const p = getPassport(travelerName); return p ? { onFile: true, expiresOn: p.expiresOn, country: p.countryCode } : { onFile: false }; };
