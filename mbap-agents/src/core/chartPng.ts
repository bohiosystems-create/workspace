import { deflateSync } from "node:zlib";
import { dailySeries } from "./pricingModel.js";

/** Minimal PNG charts for the CFO report (no libraries, no text in the picture: the report text carries the figures and the legend). Black on white. */
const crcTable = (() => { const t: number[] = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer) => { const t = Buffer.from(type), l = Buffer.alloc(4), c = Buffer.alloc(4); l.writeUInt32BE(data.length); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([l, t, data, c]); };
export class Canvas {
  px: Uint8Array; constructor(public w: number, public h: number) { this.px = new Uint8Array(w * h).fill(255); }
  set(x: number, y: number, v: number) { x = Math.round(x); y = Math.round(y); if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.px[y * this.w + x] = v; }
  line(x0: number, y0: number, x1: number, y1: number, v = 0, thick = 1, dash = 0) {
    const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1); for (let i = 0; i <= n; i++) { if (dash && Math.floor(i / dash) % 2) continue; const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n; for (let a = 0; a < thick; a++) for (let b = 0; b < thick; b++) this.set(x + a - (thick >> 1), y + b - (thick >> 1), v); }
  }
  rect(x0: number, y0: number, x1: number, y1: number, v = 0) { for (let y = Math.round(y0); y <= Math.round(y1); y++) for (let x = Math.round(x0); x <= Math.round(x1); x++) this.set(x, y, v); }
  png(): Buffer { const raw = Buffer.alloc((this.w + 1) * this.h); for (let y = 0; y < this.h; y++) { raw[y * (this.w + 1)] = 0; Buffer.from(this.px.buffer, y * this.w, this.w).copy(raw, y * (this.w + 1) + 1); }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(this.w, 0); ihdr.writeUInt32BE(this.h, 4); ihdr[8] = 8; ihdr[9] = 0; return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]); }
}
const frame = (c: Canvas, L: number, T: number, R: number, B: number, ymax: number) => { c.line(L, T, L, B, 0, 2); c.line(L, B, R, B, 0, 2); for (let i = 1; i <= 4; i++) { const y = B - ((B - T) * i) / 4; c.line(L, y, R, y, 200, 1); } void ymax; };

/** Year to date: cumulative litres, plan (grey dashed) against actual (black). */
export function cumulativeChart(now = new Date()): Buffer | null {
  const s = dailySeries(now); if (s.length < 2) return null; const c = new Canvas(900, 420), L = 50, R = 880, T = 20, B = 390, ymax = Math.max(...s.map((p) => Math.max(p.plannedCum, p.actualCum)), 1), n = s.length;
  frame(c, L, T, R, B, ymax); const X = (i: number) => L + ((R - L) * i) / (n - 1), Y = (v: number) => B - ((B - T) * v) / ymax;
  for (let i = 1; i < n; i++) { c.line(X(i - 1), Y(s[i - 1].plannedCum), X(i), Y(s[i].plannedCum), 130, 2, 6); c.line(X(i - 1), Y(s[i - 1].actualCum), X(i), Y(s[i].actualCum), 0, 3); } return c.png();
}
/** Last 30 days: litres per day, plan (grey bar) beside actual (black bar). */
export function dailyChart(now = new Date()): Buffer | null {
  const s = dailySeries(now).slice(-30); if (!s.length) return null; const c = new Canvas(900, 420), L = 50, R = 880, T = 20, B = 390, ymax = Math.max(...s.map((p) => Math.max(p.planned, p.actual)), 1), w = (R - L) / s.length;
  frame(c, L, T, R, B, ymax); const Y = (v: number) => B - ((B - T) * v) / ymax; s.forEach((p, i) => { const x = L + i * w; c.rect(x + w * 0.1, Y(p.planned), x + w * 0.45, B - 1, 170); c.rect(x + w * 0.5, Y(p.actual), x + w * 0.9, B - 1, 0); }); return c.png();
}
