import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export const DATA_DIR = () => process.env.MBAP_DATA_DIR ?? "data-out";

/** Tiny JSON-file persistence (atomic write). Swap for a database when you outgrow one instance. */
export function loadJson<T>(name: string, fallback: T): T {
  const f = `${DATA_DIR()}/${name}.json`;
  if (!existsSync(f)) return fallback;
  try { return JSON.parse(readFileSync(f, "utf8")) as T; } catch { return fallback; }
}
export function saveJson(name: string, data: unknown, mode?: number) {
  mkdirSync(DATA_DIR(), { recursive: true });
  const f = `${DATA_DIR()}/${name}.json`, tmp = f + ".tmp";
  writeFileSync(tmp, JSON.stringify(data, null, 2), mode ? { mode } : undefined);
  renameSync(tmp, f);
}
