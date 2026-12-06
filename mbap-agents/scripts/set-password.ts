import { createInterface } from "node:readline";
import { hashPassword, passwordProblem } from "../src/core/panelAuth.js";

/** Ask for the panel password twice (hidden), print the hash to put in .env as MBAP_PASSWORD_HASH. The password itself is never written anywhere. */
const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
let hidden = false; const orig = out._writeToOutput.bind(rl); out._writeToOutput = (s: string) => { if (!hidden || s === "\r\n" || s === "\n") orig(s); };
const ask = (q: string) => new Promise<string>((res) => { process.stdout.write(q); hidden = true; rl.question("", (a) => { hidden = false; process.stdout.write("\n"); res(a); }); });
const a = await ask("New panel password (12+ characters): "), b = await ask("Again: "); rl.close();
const problem = passwordProblem(a); if (problem) { console.error("Not set: " + problem + "."); process.exit(1); } if (a !== b) { console.error("Not set: the two entries differ."); process.exit(1); }
console.log("\nAdd this line to the server's environment (.env), then restart:\n\nMBAP_PASSWORD_HASH=" + hashPassword(a) + "\n");
