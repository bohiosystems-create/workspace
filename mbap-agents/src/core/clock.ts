import { getSettings } from "./settings.js";
/**
 * THE clock. Every date the system stores or compares is a UTC date ("2026-12-20" = that day in UTC) or a UTC timestamp.
 * Dubai time is used ONLY to decide when a daily job runs (the 08:00 chase, the 09:00 reminder, "once a day" bookkeeping): dubaiHour / dubaiDay.
 * A date or time a person typed without a time zone (an ETA, an uplift date) is read as UTC, whatever the server's own time zone is.
 */
export const utcDay = (d: Date = new Date()): string => d.toISOString().slice(0, 10);
export const addDays = (isoDay: string, n: number): string => new Date(Date.parse(isoDay + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
/** Schedules only: the day and time in the schedule time zone (Settings, REPORT_TZ; default Asia/Dubai). The scheduler uses the same. */
export function scheduleTime(d: Date = new Date()): { date: string; hour: number; hm: string } {
  let tz = getSettings().timezone || "Asia/Dubai";
  for (let i = 0; i < 2; i++) { try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
    const h = p.hour === "24" ? "00" : p.hour; return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(h), hm: `${h}:${p.minute}` };
  } catch { tz = "Asia/Dubai"; } } // an unknown zone name falls back to Dubai
  const x = new Date(d.getTime() + 4 * 36e5); return { date: x.toISOString().slice(0, 10), hour: x.getUTCHours(), hm: x.toISOString().slice(11, 16) };
}
export const dubaiHour = (d: Date = new Date()): number => scheduleTime(d).hour;
export const dubaiDay = (d: Date = new Date()): string => scheduleTime(d).date;
const ZONE = /(z|\butc|\bgmt|[+-]\d{2}:?\d{2})\s*$/i, ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/;
/** A typed date/time as a UTC timestamp (NaN when unreadable). With no zone it is UTC; "+03:00", "Z" or "UTC" are honoured. */
export function parseUtc(v: string): number {
  const t = v.trim(); if (!t) return NaN;
  if (ZONE.test(t)) return Date.parse(t.replace(/\s*utc\s*$/i, " GMT"));
  if (ISO.test(t)) return Date.parse(t.length === 10 ? t + "T00:00:00Z" : t + "Z");
  return Date.parse(t + " GMT");
}
