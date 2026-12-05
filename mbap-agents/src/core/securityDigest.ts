import { readFileSync, existsSync } from "node:fs";
import { verifyAudit } from "./audit.js";
import { loadJson, saveJson, DATA_DIR } from "./persist.js";
import { tellOwner } from "./ownerNotify.js";

/** Weekly security email to the owner: audit-chain status and its last hash (keep it: it proves nothing was rewritten), failed panel logins, lock-outs, bad webhook signatures, away-mode use. */
export function securityDigest(now = new Date()): string {
  const v = verifyAudit(), since = now.getTime() - 7 * 864e5, f = `${DATA_DIR()}/audit.jsonl`, c: Record<string, number> = {};
  if (existsSync(f)) for (const l of readFileSync(f, "utf8").split("\n").filter(Boolean)) { try { const o = JSON.parse(l) as { ts?: string; type?: string }; if (o.ts && Date.parse(o.ts) >= since && o.type) c[o.type] = (c[o.type] ?? 0) + 1; } catch { /* skip */ } }
  const n = (k: string) => c[k] ?? 0;
  return `Weekly security check ${now.toISOString().slice(0, 10)}\nAudit trail: ${v.ok ? "INTACT" : `BROKEN at line ${v.brokenAt}: investigate now`} (${v.lines} lines). Last hash, keep a copy: ${v.lastHash}\nFailed panel logins: ${n("panel_login_failed")}; lock-outs: ${n("panel_locked_out")}; bad webhook signatures: ${n("webhook_bad_signature")}.\nAway mode started: ${n("away_started")} time(s); quotes sent automatically while away or by rule: ${n("quote_sent")} sent in total; payment proofs held for you: ${n("payment_proof_logged")} logged.\nOwner phone calls made: ${n("owner_called")}.`;
}
export async function securityDigestIfDue(now = new Date()): Promise<boolean> {
  const l = loadJson<{ at?: string }>("security-digest-at", {}); if (l.at && now.getTime() - Date.parse(l.at) < 7 * 864e5) return false; saveJson("security-digest-at", { at: now.toISOString() });
  await tellOwner("MBAP weekly security check", securityDigest(now), `security:${now.toISOString().slice(0, 10)}`); return true;
}
