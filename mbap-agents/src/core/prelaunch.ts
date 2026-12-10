/** Before operations start (PRELAUNCH=1): one fixed thank-you note instead of quoting. Used by the rfq@ mailbox poller and the website form. */
export const prelaunch = () => process.env.PRELAUNCH === "1";
/**
 * TEST MODE (PRELAUNCH=1): the only outside addresses anything is ever emailed to are the owner's own: the two Gmail test accounts
 * (one plays the client, one the supplier/refueller) and the owner's mb@ account. No "TEST" in the subject or body is needed, and no list
 * has to be kept: mail from these addresses is handled as a full test request, and every message to any other outside address is held
 * (gateProblem in outgate.ts). Our own mailboxes (rfq@, logistics@...) are internal and unaffected.
 * Extra addresses can be added with TEST_ADDRESSES (and the older PRELAUNCH_TESTERS / TEST_SUPPLIERS still count), never removed.
 */
export const TEST_MODE_ADDRESSES = ["matteo.bevilacqua1704@gmail.com", "matteobvilacqua@gmail.com", "mb@jeddahsicon.com"];
const envList = (k: string) => (process.env[k] ?? "").toLowerCase().split(/[\s,;]+/).filter(Boolean);
export const testModeAddress = (addr?: string) => !!addr && [...TEST_MODE_ADDRESSES, ...envList("TEST_ADDRESSES"), ...envList("PRELAUNCH_TESTERS"), ...envList("TEST_SUPPLIERS")].includes(addr.trim().toLowerCase());
/** Older name: an address the owner tests from. */
export const prelaunchTester = testModeAddress;
export const PRELAUNCH_TEXT = "Thank you very much for getting in touch with m.b.a.p.\n\nWe will be starting operations in January 2027. From then on, feel free to get in touch with any fuel request.\n\nKind regards,\nm.b.a.p.";
