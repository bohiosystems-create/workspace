import { scryptSync, randomBytes, timingSafeEqual, createHash } from "node:crypto";
import { loadJson, saveJson } from "./persist.js";

/**
 * Username and password login for the control panel.
 *  - The username is MBAP_USERNAME (not secret, but required).
 *  - The password is never stored: MBAP_PASSWORD_HASH holds a salted scrypt hash made by `npm run set-password`.
 *  - A correct password opens a session: a random 256-bit id in an HttpOnly, SameSite=Strict cookie (Secure over HTTPS). Only its SHA-256 is kept in memory.
 *  - Sessions end after 12 hours, or 60 minutes without use, or on logout. They survive a restart: only the SHA-256 of each id is written to disk (owner-only file).
 *  - Every change made through the panel must carry the session's CSRF token in the x-mbap-csrf header.
 */
const N = 1 << 15, R = 8, P = 1, KEYLEN = 32;
export const passwordMode = () => !!(process.env.MBAP_PASSWORD_HASH ?? "").trim();
/** The panel username (MBAP_USERNAME). Login needs it and the password; without it nobody can sign in. Case does not matter. */
export const panelUsername = () => (process.env.MBAP_USERNAME ?? "").trim().toLowerCase();
export function usernameProblem(u: string): string | null { return /^[a-z0-9._-]{3,40}$/i.test(u.trim()) ? null : "use 3 to 40 letters, digits, dots, dashes or underscores"; }
/** Constant-time check of username and password together: a wrong username costs the same time as a wrong password, so neither can be guessed apart. */
export function verifyLogin(user: unknown, pw: unknown): boolean {
  if (typeof user !== "string" || typeof pw !== "string" || user.length > 100 || pw.length > 200) return false;
  const want = panelUsername(); const a = createHash("sha256").update(user.trim().toLowerCase()).digest(), b = createHash("sha256").update(want).digest();
  const userOk = !!want && timingSafeEqual(a, b), pwOk = verifyPassword(pw); return userOk && pwOk;
}

export function hashPassword(pw: string): string {
  const salt = randomBytes(16); const h = scryptSync(pw, salt, KEYLEN, { N, r: R, p: P, maxmem: 128 * N * R * 2 });
  return ["scrypt", N, R, P, salt.toString("base64"), h.toString("base64")].join("$");
}
export function verifyPassword(pw: string, stored = process.env.MBAP_PASSWORD_HASH ?? ""): boolean {
  const [alg, n, r, p, salt, hash] = stored.trim().split("$"); if (alg !== "scrypt" || !hash) return false;
  const want = Buffer.from(hash, "base64"), n_ = Number(n);
  if (!Number.isInteger(n_) || n_ < 1 << 14 || n_ > 1 << 20) return false;
  try { const got = scryptSync(pw, Buffer.from(salt, "base64"), want.length, { N: n_, r: Number(r), p: Number(p), maxmem: 128 * n_ * Number(r) * 2 }); return got.length === want.length && timingSafeEqual(got, want); } catch { return false; }
}
/** At least 12 characters, not one repeated character, not a single common word. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 12) return "use at least 12 characters"; if (new Set(pw).size < 5) return "use more different characters";
  if (/^(password|qwerty|letmein|12345678|administrator)/i.test(pw)) return "that is too easy to guess"; return null;
}

interface Sess { csrf: string; created: number; seen: number }
let mem: Map<string, Sess> | null = null;
const sess = () => (mem ??= new Map(Object.entries(loadJson<Record<string, Sess>>("panel-sessions", {}))));
const persist = () => saveJson("panel-sessions", Object.fromEntries(sess()), 0o600);
const IDLE = 60 * 60_000, MAX_AGE = 12 * 3600_000, MAX_SESSIONS = 5, COOKIE = "mbap_session";
const key = (id: string) => createHash("sha256").update(id).digest("hex");
export function startSession(now = Date.now()): { id: string; csrf: string } {
  const sessions = sess(); for (const [k, s] of sessions) if (now - s.seen > IDLE || now - s.created > MAX_AGE) sessions.delete(k);
  while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value as string);
  const id = randomBytes(32).toString("base64url"), csrf = randomBytes(24).toString("base64url"); sessions.set(key(id), { csrf, created: now, seen: now }); persist(); return { id, csrf };
}
export function readSession(cookieHeader: string | undefined, now = Date.now()): { id: string; csrf: string } | null {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_-]{20,80})`).exec(cookieHeader ?? ""); if (!m) return null;
  const sessions = sess(), s = sessions.get(key(m[1])); if (!s) return null;
  if (now - s.seen > IDLE || now - s.created > MAX_AGE) { sessions.delete(key(m[1])); persist(); return null; }
  const was = s.seen; s.seen = now; if (now - was > 60_000) persist(); // the idle clock on disk is at most a minute behind
  return { id: m[1], csrf: s.csrf };
}
export const endSession = (cookieHeader: string | undefined) => { const s = readSession(cookieHeader); if (s) { sess().delete(key(s.id)); persist(); } };
export const endAllSessions = () => { sess().clear(); persist(); };
export const sessionCookie = (id: string, secure: boolean) => `${COOKIE}=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${MAX_AGE / 1000}${secure ? "; Secure" : ""}`;
export const clearCookie = (secure: boolean) => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;
export const csrfOk = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length > 0 && x.length === y.length && timingSafeEqual(x, y); };
