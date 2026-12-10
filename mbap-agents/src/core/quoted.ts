/**
 * Only the sender's NEW words, in any language, before any AI or code reads a message.
 * Layers (each one alone is enough most of the time; together they cover Gmail, Outlook, Apple Mail and phones in any language):
 *  1. Microsoft Graph's own uniqueBody (the part of the message that is not in earlier messages of the conversation), chosen by the inbox reader;
 *  2. lines quoted with ">" and everything after a reply header or separator, in many languages, even when Gmail wraps the header over two lines;
 *  3. our own sent text, when the client pasted it back without a header (our signature block and the quotation's fixed lines).
 * Then the "TEST" marker the owner puts at the start of a test request is taken off, so it never changes how a message is read.
 */

// "On Mon, 20 Dec 2026 at 10:00, Name <a@b.c> wrote:" and the same in other languages. The header may be wrapped over up to 3 lines.
const ON_WROTE = [
  String.raw`On\b[\s\S]{4,300}?\bwrote\s*:`, // English
  String.raw`Il giorno\b[\s\S]{4,300}?\bha scritto\s*:`, String.raw`\bIl\s[\s\S]{4,300}?\bha scritto\s*:`, // Italian
  String.raw`Le\b[\s\S]{4,300}?\ba [ée]crit\s*:`, // French
  String.raw`Am\b[\s\S]{4,300}?\bschrieb\b[\s\S]{0,120}?:`, // German
  String.raw`El\b[\s\S]{4,300}?\bescribi[óo]\s*:`, // Spanish
  String.raw`(?:Em|No dia)\b[\s\S]{4,300}?\bescreveu\s*:`, // Portuguese
  String.raw`Op\b[\s\S]{4,300}?\bschreef\b[\s\S]{0,120}?:`, // Dutch
  String.raw`(?:Den|På)\b[\s\S]{4,300}?\bskrev\b[\s\S]{0,120}?:`, // Danish, Norwegian, Swedish
  String.raw`W dniu\b[\s\S]{4,300}?\bnapisa[łl]\w*\s*:`, // Polish
  String.raw`[\s\S]{4,300}?tarihinde[\s\S]{0,200}?yazd[ıi]\s*:`, // Turkish
  String.raw`[\s\S]{4,300}?\bнаписал\w*\s*:`, // Russian
  String.raw`في[\s\S]{4,300}?كتب[\s\S]{0,150}?:`, // Arabic
  String.raw`在[\s\S]{4,300}?写道\s*[:：]`, // Chinese
  String.raw`[\s\S]{4,300}?のメッセージ\s*[:：]`, // Japanese
];
// "-----Original Message-----" and friends
const SEPARATORS = String.raw`-{2,}\s*(?:Original Message|Messaggio originale|Message d'origine|Ursprüngliche Nachricht|Mensaje original|Mensagem original|Oorspronkelijk bericht|Originalmeddelande|Wiadomość oryginalna|Исходное сообщение|الرسالة الأصلية|Forwarded message|Messaggio inoltrato|Message transféré|Weitergeleitete Nachricht|Mensaje reenviado)\s*-{2,}|Begin forwarded message:|_{20,}`;
// Outlook's header block: "From: ... Sent: ..." in many languages (the first two lines of the quoted header)
const FROM = String.raw`(?:From|Da|De|Von|Van|Från|Fra|Od|От|Kimden|من|发件人|差出人)\s*:\s?.+\n\s*(?:Sent|Date|Inviato|Data|Envoyé|Date|Gesendet|Datum|Enviado|Fecha|Verzonden|Skickat|Sendt|Wysłano|Отправлено|Gönderildi|Tarih|التاريخ|تاريخ الإرسال|发送时间|日時|送信日時|To|A|À|An|Para|Aan|Till|Til|Do|Кому|Kime|إلى|收件人|宛先)\s*:`;

const CUT = new RegExp(`\\n\\s*(?:${ON_WROTE.join("|")}|${SEPARATORS}|${FROM})`, "i");
// our own fixed lines: if a client pastes our email back without a header, everything from here on is ours
const OURS = /\n\s*(?:Sally\s*[-–]\s*m\.b\.a\.p\.|MBAP Logistics\b|m\.b\.a\.p\. never changes its bank details|Your request, exactly as we received it:|MBAP Systems Consulting|Dubai Silicon Oasis|DSO-IFZA)/i;

/** The sender's own new words: quoted history, forwarded mail and our pasted-back text removed. */
export function stripQuoted(body: string, max = 4000): string {
  let t = `\n${(body ?? "").replace(/\r\n?/g, "\n")}`;
  const cut = CUT.exec(t); if (cut) t = t.slice(0, cut.index);
  const ours = OURS.exec(t); if (ours) t = t.slice(0, ours.index);
  t = t.split("\n").filter((l) => !/^\s*>/.test(l)).join("\n"); // "> quoted" lines
  return t.replace(/\n{3,}/g, "\n\n").trim().slice(0, max);
}

/** The owner's "TEST" marker at the start of a message, taken off before anything reads it (it is noted separately). */
export const stripTestMarker = (t: string): string => t.replace(/^\s*TEST\b[\s:,.\-–]*/, "");
export const hasTestMarker = (t: string): boolean => /^\s*TEST\b/.test(t);

/** What the readers see: new words only, without the TEST marker. */
export const ownWords = (body: string, max = 4000): string => stripTestMarker(stripQuoted(body, max));
