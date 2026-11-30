import type { Session } from "./types.js";
const sessions = new Map<string, Session>();
/** In-memory conversation state. Use Redis/DB before running more than one instance. */
export function getSession(id: string, actor: Session["actor"]): Session {
  let s = sessions.get(id); if (!s) { s = { id, actor, history: [] }; sessions.set(id, s); }
  if (s.history.length > 40) s.history.splice(0, s.history.length - 40);
  return s;
}
