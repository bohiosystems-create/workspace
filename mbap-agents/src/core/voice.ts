import { recordUsage } from "./usage.js";
/** ElevenLabs speech: the API key stays on the server; the browser only talks to our /api/stt and /api/tts. */
const KEY = () => process.env.ELEVENLABS_API_KEY;
export const voiceEnabled = () => !!KEY();

export async function speechToText(audio: Buffer, contentType: string): Promise<string> {
  const fd = new FormData();
  fd.append("model_id", process.env.ELEVENLABS_STT_MODEL ?? "scribe_v1");
  fd.append("file", new Blob([new Uint8Array(audio)], { type: contentType || "audio/webm" }), "speech.webm");
  const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": KEY()! }, body: fd });
  if (!res.ok) throw new Error(`ElevenLabs speech-to-text failed (${res.status})`);
  recordUsage({ type: "stt_calls", qty: 1 });
  return ((await res.json()) as { text: string }).text.trim();
}

export async function textToSpeech(text: string): Promise<Buffer> {
  const voice = process.env.ELEVENLABS_VOICE_ID ?? "21m00Tcm4TlvDq8ikWAM";
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}`, {
    method: "POST",
    headers: { "xi-api-key": KEY()!, "content-type": "application/json", accept: "audio/mpeg" },
    body: JSON.stringify({ text: text.slice(0, 2500), model_id: process.env.ELEVENLABS_TTS_MODEL ?? "eleven_multilingual_v2" }),
  });
  if (!res.ok) throw new Error(`ElevenLabs text-to-speech failed (${res.status})`);
  recordUsage({ type: "tts_chars", qty: Math.min(text.length, 2500) });
  return Buffer.from(await res.arrayBuffer());
}
