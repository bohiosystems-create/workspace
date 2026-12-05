import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { AgentId } from "../core/types.js";
import { getSettings, setReportFormat, undoReportFormat } from "../core/settings.js";
import { ctx } from "../core/context.js";
import { setReportNote } from "../core/reportNote.js";

/** Only the signed-in owner may read or change report formats. */
const owner = () => { const c = ctx(); return !c || c.session.actor.kind === "internal"; };

/** Lets the owner reshape an agent's morning report just by asking ("shorter", "overdue first", "in Arabic"). */
export function reportFormatTools(id: AgentId) {
  return [
    betaZodTool({
      name: "get_report_format",
      description: "Read the current format instructions for YOUR morning report email to the owner.",
      inputSchema: z.object({}),
      run: async () => (owner() ? getSettings().agents[id].report.format : "REFUSED: owner only."),
    }),
    betaZodTool({
      name: "set_report_format",
      description: "Replace the format instructions for your morning report. When the owner asks for a change (shorter, different order, other language, new section, drop a section), first call get_report_format, apply ONLY the requested change, and pass the COMPLETE new instructions here. Keep sections' data sources real: never add a section you have no tool for without telling the owner. The previous version is kept so the owner can undo.",
      inputSchema: z.object({ newFormat: z.string().min(20).max(3000).describe("The complete new format instructions") }),
      run: async ({ newFormat }) => { if (!owner()) return "REFUSED: owner only."; setReportFormat(id, newFormat); return "Report format updated. It applies from the next report; the owner can also send one now from the control panel, or undo this change."; },
    }),
    betaZodTool({
      name: "set_report_note",
      description: "A change for the NEXT report only (\"tomorrow put receivables first\", \"today skip the graphs\", \"add a line on Kinshasa\"). It is used once and then dropped; the standing format is not touched. Use set_report_format when the owner wants it to stay.",
      inputSchema: z.object({ note: z.string().min(3).max(1000) }),
      run: async ({ note }) => { if (!owner()) return "REFUSED: owner only."; setReportNote(id, note); return "Noted: it applies to the next report only."; },
    }),
    betaZodTool({
      name: "undo_report_format",
      description: "Revert the morning report format to the previous version.",
      inputSchema: z.object({}),
      run: async () => (!owner() ? "REFUSED: owner only." : undoReportFormat(id) ? "Reverted to the previous format." : "No earlier version to revert to."),
    }),
  ];
}
