/** Rebuilds src/data/airport-tz.json ({IATA: IANA zone}) from the npm package "airport-timezone" for every IATA code in src/data/airports.json. Run: npm run tz:refresh */
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const d = mkdtempSync(join(tmpdir(), "tz-")); execSync("npm pack airport-timezone@latest --silent", { cwd: d }); execSync("tar xzf airport-timezone-*.tgz", { cwd: d, shell: "/bin/bash" });
const src = JSON.parse(readFileSync(join(d, "package", "airports.json"), "utf8")) as { code: string; timezone?: string }[], zone = new Map(src.filter((x) => x.timezone).map((x) => [x.code, x.timezone!]));
const ours = (JSON.parse(readFileSync("src/data/airports.json", "utf8")) as { airports: { iata: string | null }[] }).airports, out: Record<string, string> = {};
for (const a of ours) if (a.iata && zone.has(a.iata)) out[a.iata] = zone.get(a.iata)!;
writeFileSync("src/data/airport-tz.json", JSON.stringify(out)); console.log(`${Object.keys(out).length} airports with a time zone`);
