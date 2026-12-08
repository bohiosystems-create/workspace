import { inflateRawSync } from "node:zlib";

/**
 * Reads the text out of an Excel (.xlsx) price list: every sheet, one line per row, cells separated by tabs. No formulas are run and no
 * macros exist in .xlsx. Built on Node's own zlib (no extra package). Hard limits keep a hostile file small: at most 40 files read from the
 * archive, 5 MB unpacked each, 20,000 characters returned. Anything unexpected returns null (the owner then reads the file himself).
 */
const MAX_UNPACKED = 5_000_000, MAX_TEXT = 20_000;
function entries(b: Buffer): Map<string, () => Buffer> {
  const out = new Map<string, () => Buffer>(); let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65_557); i--) if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("not a zip file");
  const n = b.readUInt16LE(eocd + 10); let p = b.readUInt32LE(eocd + 16);
  for (let k = 0; k < Math.min(n, 400); k++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error("bad zip directory");
    const method = b.readUInt16LE(p + 10), csize = b.readUInt32LE(p + 20), usize = b.readUInt32LE(p + 24), nl = b.readUInt16LE(p + 28), xl = b.readUInt16LE(p + 30), cl = b.readUInt16LE(p + 32), off = b.readUInt32LE(p + 42);
    const name = b.toString("utf8", p + 46, p + 46 + nl); p += 46 + nl + xl + cl;
    out.set(name, () => {
      if (usize > MAX_UNPACKED || b.readUInt32LE(off) !== 0x04034b50) throw new Error("entry too large or damaged");
      const start = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28), data = b.subarray(start, start + csize);
      if (method === 0) return Buffer.from(data);
      if (method === 8) return inflateRawSync(data, { maxOutputLength: MAX_UNPACKED });
      throw new Error("unsupported compression");
    });
  }
  return out;
}
const unxml = (s: string) => s.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, "&");
export function xlsxText(bytes: Buffer): string | null {
  try {
    const z = entries(bytes), shared: string[] = [];
    const ss = z.get("xl/sharedStrings.xml"); if (ss) for (const m of ss().toString("utf8").matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(unxml(m[1]));
    const sheets = [...z.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort((a, b) => parseInt(a.replace(/\D/g, "")) - parseInt(b.replace(/\D/g, ""))).slice(0, 39);
    if (!sheets.length) return null;
    const lines: string[] = [];
    for (const name of sheets) {
      lines.push(`[sheet ${name.replace(/\D/g, "")}]`);
      for (const r of z.get(name)!().toString("utf8").matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
        const cells = [...r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
          const t = /\bt="(\w+)"/.exec(c[1])?.[1], inner = c[2] ?? "", v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
          return t === "s" ? shared[Number(v)] ?? "" : t === "inlineStr" ? unxml(/<is>([\s\S]*?)<\/is>/.exec(inner)?.[1] ?? "") : v !== undefined ? unxml(v) : "";
        });
        if (cells.some((x) => x.trim())) lines.push(cells.join("\t"));
        if (lines.join("\n").length > MAX_TEXT) return lines.join("\n").slice(0, MAX_TEXT);
      }
    }
    return lines.join("\n").slice(0, MAX_TEXT);
  } catch { return null; }
}
