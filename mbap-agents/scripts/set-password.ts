import { createInterface } from "node:readline";
import { hashPassword, passwordProblem, usernameProblem } from "../src/core/panelAuth.js";

/**
 * Ask for the panel username and password (the password twice, hidden), then print the two lines for the server's
 * environment: MBAP_USERNAME and MBAP_PASSWORD_HASH. The password itself is never written anywhere.
 */
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const out = rl as unknown as { _writeToOutput: (s: string) => void };
const orig = out._writeToOutput.bind(rl);
let hidden = false, prompt = "";
// While a password is typed, let the question through (readline redraws it with the typed text) but never the typed characters.
out._writeToOutput = (s: string) => {
  if (!hidden) return orig(s);
  const i = prompt ? s.lastIndexOf(prompt) : -1;
  if (i >= 0) return orig(s.slice(0, i + prompt.length));
  if (s === "\r\n" || s === "\n") orig(s);
};
const ask = (q: string, secret: boolean) => new Promise<string>((res) => {
  prompt = q; hidden = false;
  rl.question(q, (a) => { hidden = false; if (secret) process.stdout.write("\n"); res(a); });
  hidden = secret; // the question is already on screen; from here on, typing is hidden
});

const user = (await ask("Panel username: ", false)).trim();
const a = await ask("New panel password (12+ characters, hidden): ", true), b = await ask("Again: ", true); rl.close();
const uProblem = usernameProblem(user); if (uProblem) { console.error("Not set: username: " + uProblem + "."); process.exit(1); }
const problem = passwordProblem(a); if (problem) { console.error("Not set: " + problem + "."); process.exit(1); }
if (a !== b) { console.error("Not set: the two entries differ."); process.exit(1); }
console.log("\nAdd these two lines to the server's environment (.env), replacing any old ones, then restart:\n\nMBAP_USERNAME=" + user.toLowerCase() + "\nMBAP_PASSWORD_HASH=" + hashPassword(a) + "\n");
