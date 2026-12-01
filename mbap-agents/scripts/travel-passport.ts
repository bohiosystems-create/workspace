/** Store a traveler's passport in the encrypted vault. Run on the server: PA_VAULT_KEY=... npm run travel:passport. Never type passport numbers into chat. */
import { createInterface } from "node:readline/promises";
import { savePassport } from "../src/travel/vault.js";
const rl = createInterface({ input: process.stdin, output: process.stdout });
const name = (await rl.question("Traveler full name as saved in their profile: ")).trim();
const number = (await rl.question("Passport number: ")).trim();
const expiresOn = (await rl.question("Expiry date (YYYY-MM-DD): ")).trim();
const countryCode = (await rl.question("Issuing country (2-letter code, e.g. IT): ")).trim().toUpperCase();
if (!/^[A-Z0-9]{5,12}$/i.test(number) || !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn) || !/^[A-Z]{2}$/.test(countryCode)) { console.error("Invalid input, nothing saved."); process.exit(1); }
savePassport(name, { number, expiresOn, countryCode }); console.log("Saved (encrypted)."); rl.close();
