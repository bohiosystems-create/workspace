/** Tiny, SAFE markdown -> HTML for report emails. Everything is HTML-escaped first, so model/customer text can't inject tags or links. */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const inline = (s: string) => esc(s).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/`([^`]+)`/g, "<code>$1</code>");

export function mdToHtml(md: string): string {
  const lines = md.replace(/\r/g, "").split("\n");
  const out: string[] = [];
  let list = false, i = 0;
  const closeList = () => { if (list) { out.push("</ul>"); list = false; } };
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) {
      closeList();
      const cells = (r: string) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      out.push('<table style="border-collapse:collapse;margin:8px 0"><thead><tr>' + cells(l).map((c) => `<th style="border:1px solid #ccc;padding:4px 8px;background:#f3f3f3;text-align:left">${inline(c)}</th>`).join("") + "</tr></thead><tbody>");
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { out.push("<tr>" + cells(lines[i]).map((c) => `<td style="border:1px solid #ccc;padding:4px 8px">${inline(c)}</td>`).join("") + "</tr>"); i++; }
      out.push("</tbody></table>");
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(l);
    if (h) { closeList(); out.push(`<h${h[1].length + 1} style="margin:14px 0 6px">${inline(h[2])}</h${h[1].length + 1}>`); }
    else if (/^\s*[-*]\s+/.test(l)) { if (!list) { out.push('<ul style="margin:4px 0 4px 18px;padding:0">'); list = true; } out.push(`<li>${inline(l.replace(/^\s*[-*]\s+/, ""))}</li>`); }
    else if (l.trim() === "") closeList();
    else { closeList(); out.push(`<p style="margin:6px 0">${inline(l)}</p>`); }
    i++;
  }
  closeList();
  return `<div style="font-family:Segoe UI,Arial,sans-serif;font-size:14px;line-height:1.45;color:#1a1a1a;max-width:720px">${out.join("\n")}</div>`;
}
