import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { DATA_DIR } from "./persist.js";

/**
 * Append-only JSONL audit trail: every tool call, escalation and approval request. Tamper-evident: each line carries the hash of the previous line, so an edited,
 * deleted or inserted line breaks the chain (verifyAudit). Keep a copy of the last hash somewhere else (the weekly security email does).
 */
let last: { dir: string; hash: string } | null = null;
const GENESIS = "0".repeat(64), h = (s: string) => createHash("sha256").update(s).digest("hex");
function tail(dir: string): string { try { const f = `${dir}/audit.jsonl`; if (!existsSync(f)) return GENESIS; const ls = readFileSync(f, "utf8").trimEnd().split("\n"); return (JSON.parse(ls[ls.length - 1]) as { hash?: string }).hash ?? GENESIS; } catch { return GENESIS; } }
export function audit(event: Record<string, unknown>) {
  try {
    const dir = DATA_DIR(); mkdirSync(dir, { recursive: true, mode: 0o700 }); if (!last || last.dir !== dir) last = { dir, hash: tail(dir) };
    const body = JSON.stringify({ ts: new Date().toISOString(), ...event, prev: last.hash }), hash = h(body); appendFileSync(`${dir}/audit.jsonl`, JSON.stringify({ ...JSON.parse(body), hash }) + "\n", { mode: 0o600 }); last.hash = hash;
  } catch { /* auditing must never break a customer reply */ }
}
/** Recompute the chain. Returns the first broken line (1-based) or null when intact, plus the last hash. */
export function verifyAudit(dir = DATA_DIR()): { ok: boolean; lines: number; brokenAt: number | null; lastHash: string } {
  const f = `${dir}/audit.jsonl`; if (!existsSync(f)) return { ok: true, lines: 0, brokenAt: null, lastHash: GENESIS }; let prev = GENESIS, n = 0;
  for (const l of readFileSync(f, "utf8").split("\n").filter(Boolean)) { n++; let o: Record<string, unknown>; try { o = JSON.parse(l); } catch { return { ok: false, lines: n, brokenAt: n, lastHash: prev }; } const { hash, ...rest } = o; if (o.prev === undefined) { prev = (hash as string) ?? prev; continue; } /* older lines written before the chain */ if (o.prev !== prev || h(JSON.stringify(rest)) !== hash) return { ok: false, lines: n, brokenAt: n, lastHash: prev }; prev = hash as string; }
  return { ok: true, lines: n, brokenAt: null, lastHash: prev };
}
