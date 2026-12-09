/** Before operations start (PRELAUNCH=1): one fixed thank-you note instead of quoting. Used by the rfq@ mailbox poller and the website form. */
export const prelaunch = () => process.env.PRELAUNCH === "1";
/** Addresses the owner listed (PRELAUNCH_TESTERS) whose TEST requests go through before launch. */
export const prelaunchTester = (addr?: string) => !!addr && (process.env.PRELAUNCH_TESTERS ?? "").toLowerCase().split(/[\s,;]+/).filter(Boolean).includes(addr.toLowerCase());
export const PRELAUNCH_TEXT = "Thank you very much for getting in touch with m.b.a.p.\n\nWe will be starting operations in January 2027. From then on, feel free to get in touch with any fuel request.\n\nKind regards,\nm.b.a.p.";
