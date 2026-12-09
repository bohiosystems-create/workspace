import { createHmac, timingSafeEqual } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { audit } from "./audit.js";
import { DATA_DIR } from "./persist.js";
import { recordUsage, withCostRef } from "./usage.js";
import { scrubOutbound } from "./supplierSecrecy.js";
import { checkGate, type Gate } from "./outgate.js";

/**
 * WhatsApp Business Cloud API adapter (Meta). Env: WHATSAPP_TOKEN, WHATSAPP_PHONE_ID, WHATSAPP_APP_SECRET (webhook signature),
 * WHATSAPP_VERIFY_TOKEN (webhook setup), WHATSAPP_FEEDBACK_TEMPLATE (+ WHATSAPP_TEMPLATE_LANG). Not configured => messages go to data-out/wa-outbox.jsonl.
 * Business-initiated messages MUST use an approved template; free text is only allowed within 24h of the customer's last message.
 */
export const waConfigured = () => !!(process.env.WHATSAPP_TOKEN && (process.env.WHATSAPP_PHONE_ID || process.env.WHATSAPP_LINES)) && process.env.MAIL_DRY_RUN !== "1";
export const digits = (n: string) => n.replace(/\D/g, "");

async function post(payload: Record<string, unknown>, label: string, phoneId?: string): Promise<string> {
  const from = phoneId ?? process.env.WHATSAPP_PHONE_ID;
  recordUsage({ type: label === "template" ? "whatsapp_template" : "whatsapp_text", qty: 1 });
  const id = `WA-${Date.now().toString(36)}`;
  if (!waConfigured()) {
    mkdirSync(DATA_DIR(), { recursive: true });
    appendFileSync(`${DATA_DIR()}/wa-outbox.jsonl`, JSON.stringify({ id, ts: new Date().toISOString(), line: from, ...payload }) + "\n");
    audit({ type: "whatsapp_sent", via: "outbox-stub", id, to: payload.to, label }); return id;
  }
  const res = await fetch(`https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION ?? "v23.0"}/${from}/messages`, {
    method: "POST", headers: { authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify({ messaging_product: "whatsapp", ...payload }),
  });
  if (!res.ok) throw new Error(`WhatsApp send failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
  audit({ type: "whatsapp_sent", via: "meta", id, to: payload.to, label }); return id;
}

export const sendWhatsAppText = async (to: string, body: string, gate: Gate, phoneId?: string): Promise<string> => (checkGate(gate, to, "whatsapp", "text"), withCostRef(gate.quoteId, () => post({ to: digits(to), type: "text", text: { body: scrubOutbound(body, to, "WhatsApp").slice(0, 4000) } }, "text", phoneId)));
export async function sendWhatsAppTemplate(to: string, params: string[], gate: Gate): Promise<string> {
  checkGate(gate, to, "whatsapp", "template");
  const name = process.env.WHATSAPP_FEEDBACK_TEMPLATE;
  if (!name) throw new Error("WHATSAPP_FEEDBACK_TEMPLATE is not set: create and get a feedback-request template approved in Meta Business Manager first");
  return withCostRef(gate.quoteId, () => post({ to: digits(to), type: "template", template: { name, language: { code: process.env.WHATSAPP_TEMPLATE_LANG ?? "en" }, components: [{ type: "body", parameters: params.map((text) => ({ type: "text", text })) }] } }, "template"));
}

/** GET handshake used by Meta when you register the webhook. Returns the challenge to echo, or null. */
export function verifyHandshake(q: URLSearchParams): string | null {
  return q.get("hub.mode") === "subscribe" && !!process.env.WHATSAPP_VERIFY_TOKEN && q.get("hub.verify_token") === process.env.WHATSAPP_VERIFY_TOKEN ? q.get("hub.challenge") : null;
}
/** X-Hub-Signature-256 = "sha256=" + HMAC-SHA256(raw body, app secret). Anything unsigned or wrongly signed is rejected. */
export function verifySignature(raw: Buffer, header: string | undefined, secret = process.env.WHATSAPP_APP_SECRET): boolean {
  if (!secret || !header?.startsWith("sha256=")) return false;
  const want = Buffer.from(createHmac("sha256", secret).update(raw).digest("hex")), got = Buffer.from(header.slice(7));
  return want.length === got.length && timingSafeEqual(want, got);
}
export interface InboundWA { from: string; id: string; text: string; /** the business number that received it (identifies the agent line) */ phoneId?: string; mediaId?: string; /** a picture or document (proof of payment) rather than a voice note */ file?: { name: string; mime: string } }
export function parseInbound(payload: any): InboundWA[] {
  const out: InboundWA[] = [];
  for (const e of payload?.entry ?? []) for (const c of e?.changes ?? []) for (const m of c?.value?.messages ?? []) {
    const phoneId = c?.value?.metadata?.phone_number_id ? String(c.value.metadata.phone_number_id) : undefined;
    if (m?.type === "text" && m.text?.body && m.from && m.id) out.push({ from: String(m.from), id: String(m.id), text: String(m.text.body), phoneId });
    else if ((m?.type === "document" || m?.type === "image") && m[m.type]?.id && m.from && m.id) out.push({ from: String(m.from), id: String(m.id), text: String(m[m.type].caption ?? ""), mediaId: String(m[m.type].id), phoneId, file: { name: String(m.document?.filename ?? `${m.type}`), mime: String(m[m.type].mime_type ?? "") } });
    else if (m?.type === "audio" && m.audio?.id && m.from && m.id) out.push({ from: String(m.from), id: String(m.id), text: "", mediaId: String(m.audio.id), phoneId });
  }
  return out;
}

/** Download a voice note: two steps (media id -> short-lived URL -> bytes), both with the access token. */
export async function fetchMedia(mediaId: string): Promise<{ data: Buffer; mime: string }> {
  const h = { authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` };
  const meta = await fetch(`https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION ?? "v23.0"}/${encodeURIComponent(mediaId)}`, { headers: h });
  if (!meta.ok) throw new Error(`media lookup failed (${meta.status})`);
  const { url, mime_type } = (await meta.json()) as { url: string; mime_type: string };
  const bin = await fetch(url, { headers: h });
  if (!bin.ok) throw new Error(`media download failed (${bin.status})`);
  return { data: Buffer.from(await bin.arrayBuffer()), mime: mime_type };
}

/** Send a file (an Excel P&L) as a WhatsApp document: upload the media, then message it. */
export async function sendWhatsAppDocument(to: string, bytes: Buffer, filename: string, caption: string, gate: Gate, phoneId?: string): Promise<string> {
  checkGate(gate, to, "whatsapp", `document ${filename}`);
  const from = phoneId ?? process.env.WHATSAPP_PHONE_ID, id = `WA-${Date.now().toString(36)}`;
  recordUsage({ type: "whatsapp_text", qty: 1, ...(gate.quoteId ? { ref: gate.quoteId } : {}) });
  if (!waConfigured()) {
    mkdirSync(DATA_DIR(), { recursive: true });
    appendFileSync(`${DATA_DIR()}/wa-outbox.jsonl`, JSON.stringify({ id, ts: new Date().toISOString(), line: from, to: digits(to), type: "document", filename, bytes: bytes.length, caption }) + "\n");
    audit({ type: "whatsapp_sent", via: "outbox-stub", id, to: digits(to), label: "document" }); return id;
  }
  const v = process.env.WHATSAPP_API_VERSION ?? "v23.0", h = { authorization: `Bearer ${process.env.WHATSAPP_TOKEN}` };
  const fd = new FormData(); fd.append("messaging_product", "whatsapp"); fd.append("type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"); fd.append("file", new Blob([new Uint8Array(bytes)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), filename);
  const up = await fetch(`https://graph.facebook.com/${v}/${from}/media`, { method: "POST", headers: h, body: fd });
  if (!up.ok) throw new Error(`WhatsApp media upload failed (${up.status})`);
  const mediaId = ((await up.json()) as { id: string }).id;
  return post({ to: digits(to), type: "document", document: { id: mediaId, filename, caption: caption.slice(0, 1000) } }, "document", phoneId);
}
