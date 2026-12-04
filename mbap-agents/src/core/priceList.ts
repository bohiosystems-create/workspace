import { randomBytes } from "node:crypto";
import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { sendMail } from "./mail.js";
import { mailboxOf } from "./mailboxes.js";
import { getSettings, saveSettings } from "./settings.js";
import { isSuppressed, ownerMailbox, suppress } from "./outreach.js";
import { sendWhatsAppText, waConfigured } from "./whatsapp.js";
import { isOwnerNumber } from "./lines.js";
import { allPoints, toUsdPerLitre } from "./marketData.js";
import { currentSheet, priceFor } from "./dailyPrice.js";
import { servedAirports } from "./quoting.js";
import { getAirport } from "../data/airports.js";
import type { Session } from "./types.js";

/**
 * The daily price list: the SDR agent's mailbox sends each client's operations team today's indicative Jet A-1 price at the airports they fly to,
 * set against the best competing price MBAP knows from the market data. It is built and worded by CODE from the CFO price sheet, never by a model:
 * only today's confirmed prices are listed, a comparison is only shown when a recent source supports it and the percentage is computed, and cost,
 * floor, margin, supplier and competitor names never appear. Recipients are only the people the owner put on the list. By default the owner approves each day's list.
 */
export interface Recipient { id: string; name: string; company: string; email: string; /** ICAO codes; empty = every airport we serve */ airports: string[] }
export interface Bench { refUsdPerL: number; asOf: string; sources: number; deltaPct: number; verdict: "below" | "in line" | "above" }
export interface ListRow { icao: string; airport: string; sellUsdPerL: number; bench?: Bench }
export interface Batch { id: string; date: string; createdAt: string; status: "pending" | "sent" | "declined" | "skipped"; rows: ListRow[]; code: string; sends: { to: string; at: string; ok: boolean; error?: string }[]; decidedBy?: string; note?: string; sources: string[] }
interface Store { seq: number; recipients: Recipient[]; batches: Batch[]; waitNoted?: string }
const st = (): Store => loadJson<Store>("price-list", { seq: 0, recipients: [], batches: [] });
const save = (s: Store) => { s.batches = s.batches.slice(-60); saveJson("price-list", s); };
export const cfg = () => getSettings().priceList;
const dateIn = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(d);
const timeIn = (d: Date, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
const ownerOnly = (a: Session["actor"]["kind"]) => (a === "internal" ? null : "REFUSED: only the owner changes the price list.");
const clean = (v: unknown, n: number) => String(v ?? "").replace(/[\r\n<>]+/g, " ").trim().slice(0, n);

// ---------------------------------------------------------------- recipients (owner-entered only)
export const listRecipients = () => st().recipients;
export function saveRecipient(r: Partial<Recipient>, actor: Session["actor"]["kind"]): string {
  const d = ownerOnly(actor); if (d) return d;
  const email = clean(r.email, 120).toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return "REFUSED: a valid email address is needed.";
  const airports = [...new Set((r.airports ?? []).map((a) => getAirport(a)?.icao ?? String(a).toUpperCase()))]; const bad = airports.filter((a) => !servedAirports().includes(a)); if (bad.length) return `REFUSED: not an airport we serve: ${bad.join(", ")}.`;
  const s = st(), ix = s.recipients.findIndex((x) => x.email === email), rec: Recipient = { id: ix >= 0 ? s.recipients[ix].id : `R-${++s.seq}`, name: clean(r.name, 80) || email, company: clean(r.company, 80), email, airports };
  if (ix >= 0) s.recipients[ix] = rec; else s.recipients.push(rec); save(s); audit({ type: "price_list_recipient_saved", id: rec.id }); return `${rec.name} (${email}) will get the daily price list${airports.length ? " for " + airports.join(", ") : " for every airport we serve"}.`;
}
export function removeRecipient(idOrEmail: string, actor: Session["actor"]["kind"]): string {
  const d = ownerOnly(actor); if (d) return d; const s = st(), n = s.recipients.length; s.recipients = s.recipients.filter((x) => x.id !== idOrEmail && x.email !== idOrEmail.toLowerCase()); save(s); return s.recipients.length < n ? "Removed from the price list." : "REFUSED: not on the list.";
}
/** A client replied "stop": off the list at once and suppressed for every other mail. */
export function unsubscribe(email: string): boolean { const s = st(), a = email.toLowerCase(), n = s.recipients.length; s.recipients = s.recipients.filter((x) => x.email !== a); suppress(a, "asked to stop the daily price list"); save(s); return s.recipients.length < n; }
export const isRecipient = (email: string) => st().recipients.some((x) => x.email === email.toLowerCase());

// ---------------------------------------------------------------- the benchmark: the best competing price we have evidence for
export function competitorRef(icao: string, now = new Date()): { refUsdPerL: number; asOf: string; sources: number; sourceNames: string[] } | null {
  const maxAge = cfg().benchmarkMaxAgeDays, latest = new Map<string, { v: number; date: string }>();
  for (const p of allPoints()) {
    if (p.kind !== "airport_price" || p.suspect || p.currency !== "USD" || p.airport !== icao || !/jet\s*a-?1/i.test(`${p.name} ${p.product ?? ""}`)) continue;
    if (now.getTime() - Date.parse(p.observedDate) > maxAge * 864e5 || Date.parse(p.observedDate) > now.getTime() + 864e5) continue;
    const v = toUsdPerLitre(p.value, p.unit); if (v === null) continue; const cur = latest.get(p.sourceName); if (!cur || p.observedDate > cur.date) latest.set(p.sourceName, { v, date: p.observedDate });
  }
  const all = [...latest.entries()]; if (all.length < cfg().benchmarkMinSources) return null;
  const best = all.reduce((a, b) => (b[1].v < a[1].v ? b : a)); return { refUsdPerL: +best[1].v.toFixed(3), asOf: all.map((x) => x[1].date).sort().at(-1)!, sources: all.length, sourceNames: all.map((x) => x[0]) };
}
const verdict = (pct: number): Bench["verdict"] => (pct <= -0.5 ? "below" : pct >= 0.5 ? "above" : "in line");

/** Only today's confirmed prices: a stale or missing row is left out, never filled in. */
export function buildRows(now = new Date()): { rows: ListRow[]; sources: string[]; left: string[] } {
  const rows: ListRow[] = [], sources = new Set<string>(), left: string[] = [], tz = getSettings().timezone;
  for (const icao of servedAirports()) {
    const r = priceFor(icao, now); const sh = currentSheet(); if (!r || r.stale || !sh || sh.date !== dateIn(now, tz)) { left.push(`${icao}: no price confirmed today`); continue; }
    const row: ListRow = { icao, airport: getAirport(icao)?.name ?? icao, sellUsdPerL: r.sellUsdPerL };
    if (cfg().benchmark) { const c = competitorRef(icao, now); if (c) { const pct = +(((r.sellUsdPerL - c.refUsdPerL) / c.refUsdPerL) * 100).toFixed(1); row.bench = { refUsdPerL: c.refUsdPerL, asOf: c.asOf, sources: c.sources, deltaPct: pct, verdict: verdict(pct) }; c.sourceNames.forEach((n) => sources.add(`${icao}: ${n}`)); } }
    rows.push(row);
  }
  return { rows, sources: [...sources], left };
}

// ---------------------------------------------------------------- the message: fixed template, no model
const benchText = (b?: Bench) => !b ? "" : b.verdict === "in line" ? `in line with the best market price we have seen (USD ${b.refUsdPerL.toFixed(3)}, ${b.asOf}, ${b.sources} source${b.sources > 1 ? "s" : ""})` : `${Math.abs(b.deltaPct).toFixed(1)}% ${b.verdict} the best market price we have seen (USD ${b.refUsdPerL.toFixed(3)}, ${b.asOf}, ${b.sources} source${b.sources > 1 ? "s" : ""})`;
export function renderList(rows: ListRow[], r: Recipient, date: string): { subject: string; body: string } | null {
  const mine = rows.filter((x) => !r.airports.length || r.airports.includes(x.icao)); if (!mine.length) return null; const t = getSettings().quotes.template, sign = [t.signatoryName, t.legalName].filter(Boolean).join("\n") || "MBAP";
  const lines = mine.map((x) => `${x.icao}  ${x.airport}\n  USD ${x.sellUsdPerL.toFixed(3)} per litre${x.bench ? `\n  ${benchText(x.bench)}` : ""}`).join("\n\n");
  return { subject: `MBAP Jet A-1 prices ${date}`, body: `Dear ${r.name},\n\nToday's indicative Jet A-1 into-plane prices, USD per litre:\n\n${lines}\n\nThese are indicative for ${date} and are not a quotation. For a firm quotation reply to this email with the airport, litres and date of uplift and you will have it within ${getSettings().quotes.slaMinutes} minutes.${cfg().benchmark && mine.some((x) => x.bench) ? "\n\nMarket figures are published or reported into-plane prices that can differ in taxes and fees; they are shown for reference." : ""}\n\nTo stop receiving this, reply "stop".\n\n${sign}` };
}

// ---------------------------------------------------------------- the day's batch: prepared by code, released by the owner (or automatically if switched on)
export const getBatch = (id: string) => st().batches.find((b) => b.id === id);
export const todaysBatch = (now = new Date()) => st().batches.find((b) => b.date === dateIn(now, getSettings().timezone));
export async function prepareBatch(now = new Date()): Promise<string> {
  const s = st(), date = dateIn(now, getSettings().timezone), id = `P-${date.replace(/-/g, "")}`; if (s.batches.find((b) => b.id === id && b.status !== "pending")) return `${id} is already ${s.batches.find((b) => b.id === id)!.status}`;
  const { rows, sources, left } = buildRows(now); s.batches = s.batches.filter((b) => b.id !== id);
  const b: Batch = { id, date, createdAt: now.toISOString(), status: rows.length ? "pending" : "skipped", rows, code: randomBytes(4).toString("hex").slice(0, 6).toUpperCase(), sends: [], sources, note: left.length ? `Left out: ${left.join("; ")}` : undefined }; s.batches.push(b); save(s);
  if (!rows.length) { await tellOwner(`No price list today: ${left.join("; ") || "no airports on the list"}.`, `Price list ${id} not sent`); return "nothing to send"; }
  if (!cfg().requireApproval) return await sendBatch(id, "auto", now);
  const n = recipientsFor(b).length; await tellOwner(`Today's price list ${id} is ready for ${n} client${n === 1 ? "" : "s"}: ${rows.map((x) => `${x.icao} ${x.sellUsdPerL.toFixed(3)}${x.bench ? ` (${x.bench.verdict === "in line" ? "in line" : Math.abs(x.bench.deltaPct) + "% " + x.bench.verdict} market)` : ""}`).join(", ")}.${rows.some((x) => x.bench?.verdict === "above") ? " Some are ABOVE the market: say \"decline\" or lower the price in Quotes first." : ""}${left.length ? ` Left out: ${left.join("; ")}.` : ""}\nReply "approve ${id}" to send, or "decline ${id}".`, `Price list waiting: ${id}`, `\n\nBy email, reply with: approve ${b.code}\n\nSources behind the comparisons (clients only see how many):\n${sources.join("\n") || "none"}\n\nExample of what a client receives:\n${(() => { const r = recipientsFor(b)[0]; return r ? renderList(rows, r, date)!.body : "(no recipients yet)"; })()}`);
  return "waiting for the owner";
}
const recipientsFor = (b: Batch) => st().recipients.filter((r) => !isSuppressed(r.email) && b.rows.some((x) => !r.airports.length || r.airports.includes(x.icao)));
async function tellOwner(text: string, subject: string, extra = "") {
  const to = ownerMailbox(), n = (process.env.OWNER_WHATSAPP ?? "").split(",").map((v) => v.trim()).filter(Boolean)[0];
  try { if (to) await sendMail({ to, subject, body: text + extra, kind: "report", ref: "price-list" }); } catch (e) { audit({ type: "price_list_notify_failed", via: "email", error: String(e).slice(0, 100) }); }
  if (n && waConfigured()) { try { await sendWhatsAppText(n, text); } catch (e) { audit({ type: "price_list_notify_failed", via: "whatsapp", error: String(e).slice(0, 100) }); } }
}
export async function sendBatch(id: string, by: "owner" | "auto", now = new Date()): Promise<string> {
  const s = st(), b = s.batches.find((x) => x.id === id); if (!b) return "REFUSED: unknown price list."; if (b.status !== "pending") return `REFUSED: ${id} is ${b.status}.`;
  const live = buildRows(now); if (b.date !== dateIn(now, getSettings().timezone) || JSON.stringify(live.rows.map((x) => [x.icao, x.sellUsdPerL, x.bench?.refUsdPerL])) !== JSON.stringify(b.rows.map((x) => [x.icao, x.sellUsdPerL, x.bench?.refUsdPerL]))) { b.rows = live.rows; b.sources = live.sources; save(s); return `REFUSED: prices or market figures changed since this list was prepared. It has been refreshed: review ${id} and approve again.`; }
  let sent = 0; const from = mailboxOf("sdr-ae");
  for (const r of recipientsFor(b)) {
    if (b.sends.some((x) => x.to === r.email && x.ok)) continue; const m = renderList(b.rows, r, b.date); if (!m) continue;
    try { await sendMail({ to: r.email, subject: m.subject, body: m.body, kind: "outreach", ref: `price-list:${b.id}`, from }); b.sends.push({ to: r.email, at: now.toISOString(), ok: true }); sent++; } catch (e) { b.sends.push({ to: r.email, at: now.toISOString(), ok: false, error: String((e as Error).message ?? e).slice(0, 100) }); }
  }
  b.status = "sent"; b.decidedBy = by; save(s); audit({ type: "price_list_sent", id, by, sent, failed: b.sends.filter((x) => !x.ok).length }); return `${id} sent to ${sent} client${sent === 1 ? "" : "s"}${b.sends.some((x) => !x.ok) ? `; ${b.sends.filter((x) => !x.ok).length} failed` : ""}.`;
}
export async function approveBatch(id: string, actor: Session["actor"]["kind"], now = new Date()) { const d = ownerOnly(actor); return d ?? (await sendBatch(id, "owner", now)); }
export function declineBatch(id: string, note: string, actor: Session["actor"]["kind"]): string { const d = ownerOnly(actor); if (d) return d; const s = st(), b = s.batches.find((x) => x.id === id); if (!b || b.status !== "pending") return "REFUSED: no such waiting price list."; b.status = "declined"; b.note = clean(note, 200) || undefined; save(s); return `${id} declined: nothing was sent.`; }

/** "approve P-20261204" on WhatsApp from the owner's number. */
export async function priceListCommand(from: string, text: string, now = new Date()): Promise<string | null> {
  const m = /^\s*(approve|send|decline|reject)\s+(P-\d{8})\b\s*(.*)$/is.exec(text); if (!m || !isOwnerNumber(from)) return null;
  return /^(approve|send)$/i.test(m[1]) ? approveBatch(m[2].toUpperCase(), "internal", now) : declineBatch(m[2].toUpperCase(), m[3], "internal");
}
/** The same by email: from the owner's address and with the code that only the notification carried. */
export async function priceListEmailApproval(from: string, subject: string, body: string, now = new Date()): Promise<string | null> {
  const owner = ownerMailbox()?.toLowerCase(); if (!owner || from.toLowerCase() !== owner) return null; const id = /\bP-\d{8}\b/i.exec(subject)?.[0].toUpperCase(); if (!id) return null; const b = getBatch(id); if (!b) return null;
  const m = /^\s*(approve|yes|send|decline|reject|no)\b[ \t]*([A-Fa-f0-9]{6})?[ \t]*(.*)$/im.exec(body.trim().split(/\r?\n/).find((l) => l.trim()) ?? ""); if (!m) return null;
  if ((m[2] ?? "").toUpperCase() !== b.code) return `${id}: not changed. Reply with the approval code from the notification email (for example "approve ${b.code}"), or use WhatsApp or the Quotes tab.`;
  return /^(approve|yes|send)$/i.test(m[1]) ? approveBatch(id, "internal", now) : declineBatch(id, m[3], "internal");
}

/** Once a day, at the configured local time, as soon as today's sheet exists. */
let running = false;
export async function runPriceListIfDue(now = new Date(), force = false): Promise<string | null> {
  const s = getSettings(), c = s.priceList, date = dateIn(now, s.timezone);
  if (running || (!force && (!c.enabled || !s.agents["sdr-ae"].enabled || c.lastRun === date || timeIn(now, s.timezone) < c.time))) return null;
  const sh = currentSheet(); if (!force && (!sh || sh.date !== date)) { // today's prices are not in yet: wait, tell the owner once after an hour
    const st0 = st(); if (st0.waitNoted !== date && timeIn(new Date(now.getTime() - 3600_000), s.timezone) >= c.time) { st0.waitNoted = date; save(st0); await tellOwner("The daily price list is waiting: today's price sheet is not ready (suppliers have not answered). Nothing goes out until it is.", "Price list waiting for prices"); } return null; }
  running = true; try { c.lastRun = date; saveSettings(); return await prepareBatch(now); } finally { running = false; }
}

export const priceListOverview = (now = new Date()) => { const s = st(), live = buildRows(now), b = todaysBatch(now), r = s.recipients[0]; return { settings: cfg(), recipients: s.recipients, live: { rows: live.rows, left: live.left, sources: live.sources }, today: b ?? null, example: r ? renderList(live.rows, r, dateIn(now, getSettings().timezone)) : null, history: s.batches.slice(-14).reverse().map((x) => ({ id: x.id, status: x.status, sent: x.sends.filter((y) => y.ok).length, failed: x.sends.filter((y) => !y.ok).length })) }; };
