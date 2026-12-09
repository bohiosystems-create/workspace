import type { Session } from "./types.js";
import { loadJson, saveJson } from "./persist.js";

/**
 * Conversations. The owner's conversations (tellus, owner WhatsApp, owner email) are saved on disk (data-out/chats.json, owner-only file)
 * so they survive a restart; strangers' conversations stay in memory only. The model sees the last 40 messages; the transcript shown in tellus
 * keeps the last 2,000 lines of each conversation.
 */
type Line = { role: "user" | "assistant"; text: string; ts: string };
interface Store { sessions: Record<string, { actor: Session["actor"]; history: Session["history"] }>; log: Record<string, Line[]> }
const KEY = "chats", MODEL_KEEP = 40, LOG_KEEP = 2000;
const sessions = new Map<string, Session>();
const store = (): Store => loadJson<Store>(KEY, { sessions: {}, log: {} });
const kept = (s: Session) => s.actor.kind === "internal";

export function getSession(id: string, actor: Session["actor"]): Session {
  let s = sessions.get(id);
  if (!s) { const saved = actor.kind === "internal" ? store().sessions[id] : undefined; s = { id, actor, history: saved?.history ?? [] }; sessions.set(id, s); }
  if (s.history.length > MODEL_KEEP) s.history.splice(0, s.history.length - MODEL_KEEP);
  return s;
}

/** Save an owner conversation after a turn, and add the turn to its transcript. */
export function saveSession(s: Session, turn?: { user: string; reply: string }, now = new Date()): void {
  if (!kept(s)) return;
  const st = store(); st.sessions[s.id] = { actor: s.actor, history: s.history.slice(-MODEL_KEEP) };
  if (turn) { const ts = now.toISOString(), l = (st.log[s.id] ??= []); l.push({ role: "user", text: turn.user, ts }, { role: "assistant", text: turn.reply, ts }); if (l.length > LOG_KEEP) l.splice(0, l.length - LOG_KEEP); }
  saveJson(KEY, st);
}

/** The saved transcript of one conversation (oldest first). */
export const chatLog = (id: string): Line[] => store().log[id] ?? [];

/** For tests. */
export const forgetSessionsInMemory = () => sessions.clear();
