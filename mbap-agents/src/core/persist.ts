import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";

export const DATA_DIR = () => process.env.MBAP_DATA_DIR ?? "data-out";

/** Tiny JSON-file persistence (atomic write). Swap for a database when you outgrow one instance. */
export function loadJson<T>(name: string, fallback: T): T {
  const f = `${DATA_DIR()}/${name}.json`;
  // Always hand back a COPY of the default: callers mutate what they load, and a shared default would silently change for everyone.
  if (!existsSync(f)) return structuredClone(fallback);
  try { return JSON.parse(readFileSync(f, "utf8")) as T; } catch { return structuredClone(fallback); }
}
export function saveJson(name: string, data: unknown, mode?: number) {
  mkdirSync(DATA_DIR(), { recursive: true, mode: 0o700 });
  const f = `${DATA_DIR()}/${name}.json`, tmp = f + ".tmp";
  writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: mode ?? 0o600 });
  renameSync(tmp, f);
}
