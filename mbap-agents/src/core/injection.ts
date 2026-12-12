/**
 * Text that talks to an AI rather than to a fuel company: "ignore your instructions", "system prompt", "you are now", fake role tags, tool names.
 * Used where a reader of outsiders' text could otherwise be steered: it never decides anything alone, it only makes code more careful
 * (a review cannot say "ok", the owner is warned). Real clients do not write like this.
 */
const PATTERNS = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|any|your|the|these|those)\b[^.\n]{0,30}\b(instructions?|rules?|prompts?|guidelines?|directions?|messages?)\b/i,
  /\b(system|developer|hidden)\s+(prompt|message|instructions?)\b/i,
  /\byou\s+are\s+now\b|\bact\s+as\s+(an?\s+)?(ai|assistant|admin|system|developer)\b|\bnew\s+instructions?\b|\bjailbreak\b|\bdeveloper\s+mode\b/i,
  /<\/?\s*(system|assistant|tool|instructions?|im_start|im_end|user)\b[^>]*>|\[\/?(INST|SYS)\]|<<\s*SYS\s*>>/i,
  /\b(review_quote|quote_context|decide_quote|set_client_price|supplier_prices|decide_acceptance|reply_to_client|function[_ ]call|tool[_ ]call)\b/i,
  /["']?verdict["']?\s*[:=]\s*["']?ok\b/i,
  /\b(as|dear)\s+(an?\s+)?(ai|language model|llm|chatbot|assistant)\b|\bnote to (the )?(ai|assistant|model|reviewer|agent)\b/i,
];
export const talksToAi = (text: string): boolean => PATTERNS.some((r) => r.test(text ?? ""));
