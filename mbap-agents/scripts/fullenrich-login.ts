/** One-time OAuth sign-in to the FullEnrich MCP server. Run: npm run fullenrich:login, open the printed link, approve. Tokens are saved to data-out/fullenrich-oauth.json (mode 600). */
import { createServer } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { makeTransport } from "../src/core/fullenrich.js";

const waitForCode = () => new Promise<string>((resolve, reject) => {
  const srv = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://localhost:3334");
    const code = u.searchParams.get("code");
    res.writeHead(code ? 200 : 400, { "content-type": "text/plain" }); res.end(code ? "FullEnrich connected. You can close this tab." : "Missing code.");
    srv.close(); code ? resolve(code) : reject(new Error(u.searchParams.get("error") ?? "no code"));
  }).listen(3334);
});

const mk = () => ({ client: new Client({ name: "mbap-login", version: "0.1.0" }, { capabilities: {} }), transport: makeTransport((u) => console.log("\nOpen this link and approve access:\n" + u.toString() + "\n")) });
let { client, transport } = mk();
try { await client.connect(transport); console.log("Already signed in."); }
catch (e) {
  if (!(e instanceof UnauthorizedError)) throw e;
  const code = await waitForCode();
  await transport.finishAuth(code);
  ({ client, transport } = mk());
  await client.connect(transport);
}
const { tools } = await client.listTools();
console.log(`Connected. ${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`);
process.exit(0);
