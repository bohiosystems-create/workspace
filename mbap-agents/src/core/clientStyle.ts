import { loadJson, saveJson } from "./persist.js";
/** How the owner wants client messages to sound ("warmer", "shorter", "formal", "sign as Matteo"), said once on WhatsApp. Facts stay code-checked whatever the style. */
interface S { current: string; history: string[] }
const KEY = "client-style", get = () => loadJson<S>(KEY, { current: "", history: [] });
export const clientStyle = () => get().current;
export function setClientStyle(text: string): string { const s = get(); s.history = [...s.history, s.current].slice(-10); s.current = text.trim().slice(0, 600); saveJson(KEY, s); return s.current ? "Client message style saved. It applies to the notes the agent writes from now on (acknowledgements and the like). The quotation itself stays on its template; change its wording with set_quote_template." : "Client message style cleared."; }
export function undoClientStyle(): string { const s = get(); if (!s.history.length) return "No earlier style."; s.current = s.history.pop()!; saveJson(KEY, s); return "Back to the previous style."; }
