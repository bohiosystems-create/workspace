import { channelReady } from "./outgate.js";
import { sendMail } from "./mail.js";
import { ownerMailbox } from "./outreach.js";
import { sendWhatsAppText, waConfigured } from "./whatsapp.js";
import { audit } from "./audit.js";

/** One message to the owner on both channels: WhatsApp and email. Failures on one channel never block the other. */
export const ownerNumbers = () => (process.env.OWNER_WHATSAPP ?? "").split(",").map((x) => x.trim()).filter(Boolean);
export async function tellOwner(subject: string, text: string, ref: string): Promise<void> {
  const n = ownerNumbers()[0], to = ownerMailbox() ?? (process.env.REPORT_TO ?? "").split(",")[0].trim();
  if (n && channelReady("whatsapp")) await sendWhatsAppText(n, text, { audience: "owner" }).catch((e) => audit({ type: "owner_wa_failed", error: String(e).slice(0, 100) }));
  if (to) await sendMail({ to, subject, body: text, kind: "report", ref, gate: { audience: "owner" } }).catch((e) => audit({ type: "owner_mail_failed", error: String(e).slice(0, 100) }));
}

/** A chase (a reminder that something still waits for the owner): WhatsApp only, never email, so the owner's inbox is not clogged.
 *  Without WhatsApp connected the chase is not sent anywhere: it stays visible in tellus and is recorded. */
export async function chaseOwner(text: string, ref: string): Promise<boolean> {
  const n = ownerNumbers()[0];
  if (!n || !channelReady("whatsapp")) { audit({ type: "owner_chase_not_sent", ref, why: "WhatsApp not connected (chases never go by email)" }); return false; }
  try { await sendWhatsAppText(n, text, { audience: "owner" }); return true; } catch (e) { audit({ type: "owner_wa_failed", error: String(e).slice(0, 100) }); return false; }
}
