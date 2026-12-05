import PDFDocument from "pdfkit";
import type { Quote } from "./quoting.js";

/** The quotation as a PDF in the m.b.a.p. design: navy frame, section bars, boxed fields. Never shows cost, margin or fee. */
const NAVY = "#14224f", CREAM = "#fffdf5", PALE = "#f3f6ff", LINE = "#7a7a7a", GAL = 3.785411784;
export interface PdfInput { q: Quote; issued: string; preparedBy: string; airportLabel: string; terms: { payment: string; delivery: string; notes: string; basis: string }; footer: { entity: string; place: string; email: string; phone: string } }
export function quotePdf(i: PdfInput): Promise<Buffer> {
  return new Promise((res, rej) => {
    const doc = new PDFDocument({ size: "A4", margin: 0 }), bufs: Buffer[] = [];
    doc.on("data", (b: Buffer) => bufs.push(b)); doc.on("end", () => res(Buffer.concat(bufs))); doc.on("error", rej);
    const W = 595.28, H = 841.89, L = 40, R = W - 40, IW = R - L, q = i.q, money = (n: number, d = 3) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    doc.rect(0, 0, W, H).fill(NAVY); doc.rect(14, 14, W - 28, H - 28).fill("#ffffff"); doc.rect(14, 14, W - 28, H - 28).lineWidth(3).stroke("#b9b9b9");
    // header
    doc.rect(L, 34, IW, 62).fill(NAVY); doc.fillColor("#ffffff").font("Helvetica-BoldOblique").fontSize(30).text("m.b.a.p.", L + 14, 48, { lineBreak: false });
    doc.font("Helvetica-BoldOblique").fontSize(24).fillColor("#f5ecd8").text("Quotation", L, 42, { width: IW - 14, align: "right", lineBreak: false }); doc.font("Helvetica-Bold").fontSize(6.5).fillColor("#d8d2c0").text("CONTRACT JET FUEL FOR UNDERSERVED AIRFIELDS", L, 76, { width: IW - 14, align: "right", characterSpacing: 1, lineBreak: false });
    let y = 108;
    const bar = (t: string) => { doc.rect(L, y, IW, 14).fill(NAVY); doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(7).text(t.toUpperCase(), L + 6, y + 4, { characterSpacing: 1, lineBreak: false }); y += 14; };
    const panel = (h: number) => { doc.rect(L, y, IW, h).fill(PALE); doc.rect(L, y, IW, h).lineWidth(0.8).stroke(LINE); };
    const field = (label: string, value: string, x: number, yy: number, w: number, h = 15) => { doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(5.8).text(label.toUpperCase(), x, yy, { width: w, characterSpacing: 0.6, lineBreak: false }); doc.rect(x, yy + 8, w, h).fill(CREAM); doc.rect(x, yy + 8, w, h).lineWidth(0.6).stroke(LINE); doc.fillColor("#000").font("Helvetica").fontSize(8).text(value || "", x + 3, yy + 8 + (h > 20 ? 3 : 4), { width: w - 6, height: h - 3, ellipsis: true }); };
    // quote details
    bar("Quote details"); panel(36); { const w = (IW - 30) / 4; [["Quote number", q.id + (q.revisionOf ? ` (replaces ${q.revisionOf})` : "")], ["Issue date", i.issued], ["Valid until", q.validUntil ?? ""], ["Prepared by", i.preparedBy]].forEach(([l, v], k) => field(l, v, L + 8 + k * (w + 4), y + 4, w)); } y += 36 + 8;
    // operator
    bar("Operator"); panel(54); { const w = (IW - 20) / 2; field("Operator name", q.contact.company ?? "", L + 8, y + 4, w); field("Contact person", q.contact.name ?? "", L + 12 + w, y + 4, w); field("Email", q.contact.email ?? "", L + 8, y + 28, w); field("Phone", q.contact.phone ? "+" + q.contact.phone.replace(/^\+/, "") : "", L + 12 + w, y + 28, w); } y += 54 + 8;
    // flight details (what is known now; the rest is completed at acceptance)
    bar("Flight details"); panel(100); { const w = (IW - 24) / 3; field("Plane type", q.aircraft ?? "", L + 8, y + 4, w); field("Registration", "", L + 12 + w, y + 4, w); field("Location (airfield / ICAO)", i.airportLabel, L + 16 + 2 * w, y + 4, w); field("Date and ETD", "", L + 8, y + 28, w); field("Date and ETA", q.upliftDate ?? "", L + 12 + w, y + 28, w); field("Fuel product", q.product, L + 16 + 2 * w, y + 28, w); field("Itinerary", "", L + 8, y + 52, IW - 16, 38); } y += 100 + 8;
    // pricing
    bar("Pricing (USD)"); const ph = 128; panel(ph); {
      const cols = [IW - 16 - 3 * 78, 78, 78, 78], x0 = L + 8; let cx = x0; ["Description", "Quantity", "Unit price (USD)", "Amount (USD)"].forEach((t, k) => { doc.rect(cx, y + 5, cols[k], 12).fill("#c9c5b8"); doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(5.8).text(t.toUpperCase(), cx + 3, y + 9, { characterSpacing: 0.5, lineBreak: false }); cx += cols[k]; });
      const lit = q.litres ?? 0, p = q.priceUsdPerL ?? 0, rows: string[][] = [[`Jet A-1 into-plane, ${i.airportLabel}`, `${lit.toLocaleString("en-US")} L`, `${money(p)} /L`, money(q.totalUsd ?? lit * p, 2)], [`(${Math.round(lit / GAL).toLocaleString("en-US")} US gallons)`, "", `${money(p * GAL)} /USG`, ""], ["", "", "", ""], ["", "", "", ""]];
      rows.forEach((r, k) => { let rx = x0; r.forEach((t, c) => { doc.rect(rx, y + 17 + k * 14, cols[c], 14).fill(CREAM); doc.rect(rx, y + 17 + k * 14, cols[c], 14).lineWidth(0.5).stroke(LINE); doc.fillColor("#000").font("Helvetica").fontSize(7.5).text(t, rx + 3, y + 21 + k * 14, { width: cols[c] - 6, lineBreak: false, ellipsis: true, align: c > 0 ? "right" : "left" }); rx += cols[c]; }); });
      const by = y + 17 + 4 * 14 + 4; field("Pricing basis", i.terms.basis, x0, by, IW - 16 - 150, 30);
      [["Subtotal", q.totalUsd !== undefined ? money(q.totalUsd, 2) : ""], ["Fees", "excl. taxes"], ["Total", q.totalUsd !== undefined ? money(q.totalUsd, 2) : ""]].forEach(([l, v], k) => { const fx = R - 8 - 130; doc.fillColor(NAVY).font("Helvetica-Bold").fontSize(6.5).text(l.toUpperCase(), fx - 8, by + 2 + k * 14, { width: 40, lineBreak: false }); doc.rect(fx + 36, by + k * 14, 94, 12).fill(CREAM); doc.rect(fx + 36, by + k * 14, 94, 12).lineWidth(0.5).stroke(LINE); doc.fillColor("#000").font(k === 2 ? "Helvetica-Bold" : "Helvetica").fontSize(7.5).text(v, fx + 39, by + 3 + k * 14, { width: 88, align: "right", lineBreak: false }); });
    } y += ph + 8;
    // terms
    bar("Terms and notes"); panel(108); { const w = (IW - 20) / 2; field("Payment terms", i.terms.payment, L + 8, y + 4, w, 26); field("Depot release and into-plane", i.terms.delivery, L + 12 + w, y + 4, w, 26); field("Notes", i.terms.notes, L + 8, y + 42, IW - 16, 58); } y += 108 + 8;
    bar("Acceptance"); panel(40); { const w = (IW - 28) / 3; field("Name and signature (m.b.a.p.)", "", L + 8, y + 4, w + 20, 26); field("Name and signature (operator)", "", L + 12 + w + 20, y + 4, w + 20, 26); field("Date", "", L + 16 + 2 * (w + 20), y + 4, w - 40, 26); } y += 40 + 10;
    // footer
    doc.rect(L, H - 62, IW, 22).fill(NAVY); doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(6.5).text(`© ${new Date().getUTCFullYear()} ${i.footer.entity.toUpperCase()} · ${i.footer.place.toUpperCase()}`, L + 8, H - 54, { characterSpacing: 0.6, lineBreak: false }); doc.text(`${i.footer.email.toUpperCase()} · ${i.footer.phone}`, L, H - 54, { width: IW - 8, align: "right", characterSpacing: 0.6, lineBreak: false });
    doc.end();
  });
}
