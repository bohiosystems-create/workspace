import { graphConfigured, graphToken } from "./mail.js";

/** Microsoft Graph (app-only) helpers for mail reading/replying and calendars. Needs Mail.ReadWrite, Mail.Send, Calendars.ReadWrite (application), scoped by an Exchange access policy. */
const G = "https://graph.microsoft.com/v1.0";
async function g(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> {
  if (!graphConfigured()) throw new Error("Microsoft 365 is not configured (MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, MAIL_SENDER)");
  const res = await fetch(G + path, { method, headers: { authorization: `Bearer ${await graphToken()}`, ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 202 || res.status === 204) return {};
  const raw = await res.text(); let j: any; try { j = JSON.parse(raw); } catch { j = null; }
  if (!res.ok) throw new Error(`Microsoft Graph ${res.status}: ${(j?.error?.message ?? raw).toString().slice(0, 200)}`);
  return j;
}
const u = encodeURIComponent;

export interface MailSummary { id: string; from: string; subject: string; received: string; preview: string; unread: boolean; attachments: boolean }
export async function listMessages(mailbox: string, o: { top?: number; unreadOnly?: boolean } = {}): Promise<MailSummary[]> {
  const q = `$top=${Math.min(o.top ?? 10, 25)}&$select=id,subject,from,receivedDateTime,bodyPreview,isRead,hasAttachments` + (o.unreadOnly ? `&$filter=${u("isRead eq false")}` : `&$orderby=${u("receivedDateTime desc")}`);
  const d = await g("GET", `/users/${u(mailbox)}/mailFolders/inbox/messages?${q}`);
  return (d.value ?? []).map((m: any) => ({ id: m.id, from: m.from?.emailAddress?.address ?? "", subject: m.subject ?? "", received: m.receivedDateTime, preview: (m.bodyPreview ?? "").slice(0, 200), unread: !m.isRead, attachments: !!m.hasAttachments }))
    .sort((a: MailSummary, b: MailSummary) => b.received.localeCompare(a.received));
}
export async function getMessage(mailbox: string, id: string) {
  const m = await g("GET", `/users/${u(mailbox)}/messages/${u(id)}?$select=id,subject,from,toRecipients,ccRecipients,receivedDateTime,body,hasAttachments`, undefined, { prefer: 'outlook.body-content-type="text"' });
  return { id: m.id, from: m.from?.emailAddress?.address ?? "", to: (m.toRecipients ?? []).map((r: any) => r.emailAddress?.address), cc: (m.ccRecipients ?? []).map((r: any) => r.emailAddress?.address), subject: m.subject ?? "", received: m.receivedDateTime, attachments: !!m.hasAttachments, body: String(m.body?.content ?? "").slice(0, 8000) };
}
/** Reply to the sender only (never reply-all), keeping the thread. */
/** Reply in the thread. Only through gatedReply (outreach.ts): the recipient is checked by the outgoing gate and the text is scrubbed like any mail. */
export const replyToMessage = (mailbox: string, id: string, comment: string) => g("POST", `/users/${u(mailbox)}/messages/${u(id)}/reply`, { comment });

export interface Busy { status: string; start: string; end: string }
export async function freeBusy(owner: string, start: string, end: string, tz: string): Promise<Busy[]> {
  const d = await g("POST", `/users/${u(owner)}/calendar/getSchedule`, { schedules: [owner], startTime: { dateTime: start, timeZone: tz }, endTime: { dateTime: end, timeZone: tz }, availabilityViewInterval: 30 }, { prefer: `outlook.timezone="${tz}"` });
  return (d.value?.[0]?.scheduleItems ?? []).filter((i: any) => ["busy", "oof", "tentative"].includes(String(i.status).toLowerCase())).map((i: any) => ({ status: i.status, start: i.start?.dateTime, end: i.end?.dateTime }));
}
export async function calendarView(owner: string, start: string, end: string, tz: string) {
  const d = await g("GET", `/users/${u(owner)}/calendarView?startDateTime=${u(start)}&endDateTime=${u(end)}&$top=50&$orderby=${u("start/dateTime")}&$select=subject,start,end,location,isOnlineMeeting,showAs`, undefined, { prefer: `outlook.timezone="${tz}"` });
  return (d.value ?? []).map((e: any) => ({ subject: e.subject, start: e.start?.dateTime, end: e.end?.dateTime, location: e.location?.displayName || undefined, online: !!e.isOnlineMeeting, showAs: e.showAs }));
}
export const createEvent = (owner: string, ev: unknown) => g("POST", `/users/${u(owner)}/events`, ev);
