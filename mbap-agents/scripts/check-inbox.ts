import { graphConfigured, graphToken } from "../src/core/mail.js";

/** Diagnostics: the newest messages in the quote mailbox's Inbox and Junk folders: time, read or unread, sender. No subjects, no contents. */
const box = (process.env.QUOTE_MAILBOX ?? process.env.MAIL_SENDER ?? "").trim();
if (!graphConfigured()) { console.log("Microsoft 365 is not configured here (keys missing, or MAIL_DRY_RUN=1)."); process.exit(1); }
const auth = { authorization: `Bearer ${await graphToken()}` };
for (const folder of ["inbox", "junkemail"]) {
  const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(box)}/mailFolders/${folder}/messages?$top=6&$orderby=receivedDateTime desc&$select=receivedDateTime,isRead,from`, { headers: auth });
  const j = (await r.json()) as { value?: { receivedDateTime: string; isRead: boolean; from?: { emailAddress?: { address?: string } } }[]; error?: { code: string; message: string } };
  console.log(`\n${box} ${folder === "inbox" ? "Inbox" : "Junk"} (HTTP ${r.status})`);
  if (j.error) { console.log(`  ${j.error.code}: ${j.error.message}`); continue; }
  if (!j.value?.length) console.log("  (empty)");
  for (const m of j.value ?? []) console.log(`  ${m.receivedDateTime}  ${m.isRead ? "read  " : "UNREAD"}  ${m.from?.emailAddress?.address ?? "?"}`);
}
