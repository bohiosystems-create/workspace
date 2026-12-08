/** Settings that would silently break something: shown at start-up. */
export function configWarnings(env = process.env): string[] {
  const w: string[] = [], low = (x?: string) => (x ?? "").trim().toLowerCase();
  const polled = new Set([env.MAIL_SENDER, env.QUOTE_MAILBOX, ...(env.AGENT_MAILBOXES ?? "").split(",").map((p) => p.split("=")[1])].map(low).filter(Boolean));
  const owner = [env.OWNER_MAILBOX, ...(env.REPORT_TO ?? "").split(",")].map(low).filter(Boolean);
  for (const o of owner) if (polled.has(o)) w.push(`the owner's address ${o} is also a mailbox the server reads. Internal alerts (with margin and floor) would land in the polled mailbox. Use a separate address for REPORT_TO / OWNER_MAILBOX.`);
  if (low(env.INSTINCT_MAILBOX) && polled.has(low(env.INSTINCT_MAILBOX))) w.push("INSTINCT_MAILBOX is a mailbox the server reads: copies for Instinct would be read back as client mail. Leave it unset.");
  if (env.TURNSTILE_SECRET && !env.TURNSTILE_SITEKEY) w.push("TURNSTILE_SECRET is set but TURNSTILE_SITEKEY is not: the form shows no check, so every website request is refused. Set both or neither.");
  if (env.TURNSTILE_SITEKEY && !env.TURNSTILE_SECRET) w.push("TURNSTILE_SITEKEY is set but TURNSTILE_SECRET is not: the check is shown but never verified. Set both or neither.");
  if (env.TWILIO_ACCOUNT_SID && !(env.OWNER_PHONE ?? "").trim()) w.push("OWNER_PHONE is not set: the urgent phone call to the owner (a quote waiting too long) cannot be made. Set it to the owner's mobile, e.g. +9665XXXXXXXX.");
  const vk = (env.VOICE_LLM_KEY ?? "").trim(); if (vk && vk.length < 24) w.push("VOICE_LLM_KEY is shorter than 24 characters: the phone agent stays off. Use a long random value.");
  if (vk.length >= 24 && !env.ELEVENLABS_WEBHOOK_SECRET) w.push("The phone agent is on but ELEVENLABS_WEBHOOK_SECRET is not set: after a call you will not be told, and the caller's request is not passed on.");
  if ((env.MBAP_PASSWORD_HASH ?? "").trim() && !(env.MBAP_USERNAME ?? "").trim()) w.push("MBAP_PASSWORD_HASH is set but MBAP_USERNAME is not, so nobody can sign in to the panel. Run: npm run set-password (it prints both lines).");
  return w;
}
