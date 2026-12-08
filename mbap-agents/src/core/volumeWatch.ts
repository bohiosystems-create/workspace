import { audit } from "./audit.js";
import { loadJson, saveJson } from "./persist.js";
import { sendMail } from "./mail.js";
import { ownerMailbox } from "./outreach.js";
import { sendWhatsAppText, waConfigured } from "./whatsapp.js";
import { getSettings } from "./settings.js";
import { feeLift, liftLost, progress, standardMarkup } from "./pricingModel.js";

/** Litres sold against the daily budget. The owner hears at once when the year-to-date falls behind by even a small amount, and again each day it stays behind. */
export function volumeStatus(now = new Date()) {
  const pg = progress(now), q = getSettings().pricing, lift = feeLift(now, now);
  return { ...pg, gapLitres: Math.round(pg.plannedToDate - pg.actualToDate), feeLiftUsdPerL: lift, feeCharged: standardMarkup(now, now), liftNotCharged: liftLost(now, now), alertAtPct: q.volumeAlertPct };
}
export function volumeText(now = new Date()): string {
  const v = volumeStatus(now), n = (x: number) => Math.round(x).toLocaleString("en-US");
  return `Litres sold year ${v.year} to date (through yesterday): ${n(v.actualToDate)} against a daily budget of ${n(v.plannedToDate)} (${v.shortfallPct}% behind, ${n(v.gapLitres)} litres). Run-rate ${(v.runRate * 100).toFixed(1)}%, projected year ${n(v.projected)} of ${n(v.plannedYear)} litres. Fee lift ${v.feeLiftUsdPerL.toFixed(4)}/L${v.liftNotCharged > 0 ? `, of which ${v.liftNotCharged.toFixed(4)}/L is lost to the fee cap` : ""}; fee charged now ${v.feeCharged.toFixed(4)}/L.`;
}
interface W { day?: string; pct?: number }
export async function volumeAlert(now = new Date()): Promise<string | null> {
  const v = volumeStatus(now); if (v.daysElapsed < 1 || v.shortfallPct < v.alertAtPct) return null;
  const w = loadJson<W>("volume-watch", {}), today = now.toISOString().slice(0, 10); if (w.day === today && (w.pct ?? 0) + 1 > v.shortfallPct) return null;
  saveJson("volume-watch", { day: today, pct: v.shortfallPct } as W);
  const text = `CFO: litres sold are behind the daily budget.\n${volumeText(now)}\nUnder the pricing rules the floor rises and a fee lift is added to quotes (never above the cap). Decide whether to act on volume or cost.`;
  const n = (process.env.OWNER_WHATSAPP ?? "").split(",").map((x) => x.trim()).filter(Boolean)[0], to = ownerMailbox() ?? (process.env.REPORT_TO ?? "").split(",")[0].trim();
  if (n && waConfigured()) await sendWhatsAppText(n, text, { audience: "owner" }).catch(() => undefined);
  if (to) await sendMail({ to, subject: `Litres behind budget: ${v.shortfallPct}% year to date`, body: text, kind: "report", ref: `volume:${today}`, gate: { audience: "owner" } }).catch(() => undefined);
  audit({ type: "volume_alert", pct: v.shortfallPct, gap: v.gapLitres }); return text;
}
