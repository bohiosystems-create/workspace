import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { randomBytes } from "node:crypto";
import { loadJson, saveJson } from "../core/persist.js";
import { isSuppressed } from "../core/outreach.js";
import { PROSPECT_SEGMENTS } from "../knowledge/geographies.js";

export interface Contact { name: string; title?: string; email?: string; phone?: string; linkedin?: string; source: string }
export interface Prospect {
  id: string; company: string; country: string; segment: (typeof PROSPECT_SEGMENTS)[number]; whyFit: string; website?: string; sources: string[];
  contacts: Contact[]; status: "new" | "contacted" | "replied" | "qualified" | "not_interested" | "do_not_contact"; notes: string[]; created: string; updated: string;
}
const load = () => loadJson<Prospect[]>("prospects", []);
const key = (c: string, k: string) => (c + "|" + k).toLowerCase().replace(/[^a-z0-9|]/g, "");

export const saveProspect = betaZodTool({
  name: "save_prospect",
  description: "Add a prospective customer to the persistent prospect list (or merge into an existing one with the same company+country). Include WHY they fit and the source URL. Only save contact details you obtained from FullEnrich or an official company page.",
  inputSchema: z.object({
    company: z.string(), country: z.string(), segment: z.enum(PROSPECT_SEGMENTS), whyFit: z.string().describe("Evidence they buy jet fuel: fleet, routes, operations"),
    website: z.string().optional(), source: z.string().describe("URL or 'fullenrich'"),
    contacts: z.array(z.object({ name: z.string(), title: z.string().optional(), email: z.string().optional(), phone: z.string().optional(), linkedin: z.string().optional(), source: z.string() })).default([]),
  }),
  run: async (i) => {
    const all = load(), k = key(i.company, i.country), now = new Date().toISOString();
    let p = all.find((x) => key(x.company, x.country) === k);
    if (!p) { p = { id: "PR-" + randomBytes(3).toString("hex"), company: i.company, country: i.country, segment: i.segment, whyFit: i.whyFit, website: i.website, sources: [i.source], contacts: [], status: "new", notes: [], created: now, updated: now }; all.push(p); }
    else { p.updated = now; if (!p.sources.includes(i.source)) p.sources.push(i.source); if (i.website && !p.website) p.website = i.website; }
    for (const c of i.contacts) if (!p.contacts.some((x) => (c.email && x.email === c.email) || x.name === c.name)) p.contacts.push(c);
    saveJson("prospects", all);
    return `Prospect ${p.id} (${p.company}, ${p.country}) saved with ${p.contacts.length} contact(s).`;
  },
});

export const listProspects = betaZodTool({
  name: "list_prospects",
  description: "List saved prospects, optionally filtered by status/country/segment. Use before researching to avoid duplicates. Contacts that unsubscribed are flagged.",
  inputSchema: z.object({ status: z.string().optional(), country: z.string().optional(), segment: z.string().optional() }),
  run: async (i) => JSON.stringify(load().filter((p) => (!i.status || p.status === i.status) && (!i.country || p.country.toLowerCase() === i.country.toLowerCase()) && (!i.segment || p.segment === i.segment))
    .map((p) => ({ ...p, contacts: p.contacts.map((c) => ({ ...c, unsubscribed: c.email ? isSuppressed(c.email) : false })) }))),
});

export const updateProspect = betaZodTool({
  name: "update_prospect",
  description: "Update a prospect's status and/or add a note (e.g. after an email, a reply or a call).",
  inputSchema: z.object({ id: z.string(), status: z.enum(["new", "contacted", "replied", "qualified", "not_interested", "do_not_contact"]).optional(), note: z.string().optional() }),
  run: async (i) => {
    const all = load(), p = all.find((x) => x.id === i.id); if (!p) return "Unknown prospect id.";
    if (i.status) p.status = i.status; if (i.note) p.notes.push(`${new Date().toISOString().slice(0, 10)}: ${i.note}`); p.updated = new Date().toISOString();
    saveJson("prospects", all); return `Updated ${p.id}.`;
  },
});
