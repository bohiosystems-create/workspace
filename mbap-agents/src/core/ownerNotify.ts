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
