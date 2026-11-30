import { basename } from "node:path";
import { sessionCost } from "./cost.js";
import { aggregateHooks, compare, OUTPUT_CAP, refires, stopHooks, type HookRow, type Refire, type StopHooks } from "./hooks.js";
import type { ParsedFile } from "./parse/records.js";
import { skills, type Skills } from "./skills.js";
import { versions, type Versions } from "./version.js";

export interface Report {
  sessions: number;
  window: { from: string; to: string } | null;
  tokenEstimate: string;
  totals: { runs: number; chars: number; estTokens: number };
  hooks: HookRow[];
  stopHooks: StopHooks;
  refires: Refire[];
  cost: {
    totalUSD: number;
    sessionsWithCost: number;
    sessions: { session: string; totalCostUSD: number; modelCosts: Record<string, number> }[];
  };
  skills: Skills;
  versions: Versions;
  subagents: number; // subagent transcripts, not counted in sessions
}

export function buildReport(files: ParsedFile[]): Report {
  let from = Infinity;
  let to = -Infinity;
  for (const { records } of files) {
    for (const { timestamp } of records) {
      const time = Date.parse(timestamp ?? "");
      if (Number.isNaN(time)) continue;
      from = Math.min(from, time);
      to = Math.max(to, time);
    }
  }
  const hooks = aggregateHooks(files);
  const chars = hooks.reduce((sum, row) => sum + row.chars, 0);
  // Re-fires and cost are the parents' own: whether a parent's cost-state includes its subagents is unknown, so never add.
  const parents = files.filter((file) => file.parent === undefined);
  const sessions = parents
    .flatMap((file) => {
      const cost = sessionCost(file);
      return cost ? [{ session: basename(file.file, ".jsonl"), ...cost }] : [];
    })
    .sort((a, b) => b.totalCostUSD - a.totalCostUSD || compare(a.session, b.session));
  return {
    sessions: parents.length,
    // Re-printed from the parsed time: Date.parse is lenient, so the raw string can hold transcript text.
    window: from <= to ? { from: new Date(from).toISOString(), to: new Date(to).toISOString() } : null,
    tokenEstimate: "chars/4, ±25%",
    totals: { runs: hooks.reduce((sum, row) => sum + row.runs, 0), chars, estTokens: Math.round(chars / 4) },
    hooks,
    stopHooks: stopHooks(files),
    refires: refires(parents),
    cost: { totalUSD: sessions.reduce((sum, s) => sum + s.totalCostUSD, 0), sessionsWithCost: sessions.length, sessions },
    skills: skills(files),
    versions: versions(files),
    subagents: files.length - parents.length,
  };
}

export const int = (n: number) => n.toLocaleString("en-US");
const day = (timestamp: string) => new Date(timestamp).toISOString().slice(0, 10);

// For transcript-derived text: keeps it on one line and free of terminal escapes.
export function clean(text: string): string {
  const line = text.replace(/[\x00-\x1f\x7f-\x9f]+/g, " ");
  return line.length > 60 ? `${line.slice(0, 57)}...` : line;
}

function label({ source, key }: HookRow): string {
  const short = clean(key);
  return source === "additional_context" ? `(additional context) ${short}` : short;
}

// The first four columns are numbers.
function table(cells: string[][]): string[] {
  const widths = cells[0]!.map((_, i) => Math.max(...cells.map((line) => line[i]!.length)));
  // Numbers align right, text columns left.
  return cells.map((line) => line.map((cell, i) => (i < 4 ? cell.padStart(widths[i]!) : cell.padEnd(widths[i]!))).join("  ").trimEnd());
}

export function formatSummary(report: Report): string {
  const { sessions, window, totals, hooks, stopHooks: stop, cost, skills: { listings, invoked } } = report;
  const footer = "Note: Claude Code deletes transcripts older than cleanupPeriodDays (default 30).";
  if (sessions === 0) return `No sessions found.\n\n${footer}`;

  const capped = hooks.reduce((sum, row) => sum + row.capped, 0);
  const cappedBytes = hooks.reduce((sum, row) => sum + row.cappedBytes, 0);
  const worst = report.refires[0];
  const causes = Object.entries(worst?.causes ?? {})
    .filter(([, n]) => n > 0)
    .map(([cause, n]) => `${int(n)} ${cause}`)
    .join(", ");

  return [
    `session-xray: ${int(sessions)} sessions${report.subagents > 0 ? ` (+${int(report.subagents)} subagent transcripts)` : ""}, ${window ? `${day(window.from)} to ${day(window.to)}` : "no timestamps"}`,
    `Hook context: ${int(totals.chars)} chars, est. ${int(totals.estTokens)} tokens (±25%), ${int(totals.runs)} runs`,
    ...(capped > 0
      ? [`Capped hook output: ${int(capped)} runs hit the ${int(OUTPUT_CAP)}-char cap; ${int(cappedBytes)} bytes in referenced files (chars count only what reached context)`]
      : []),
    worst
      ? `Worst re-fire: ${clean(worst.session)}, ${int(worst.runs)} SessionStart runs, ${int(worst.compactions)} compactions (${causes})`
      : "No SessionStart runs.",
    `Stop hooks: ${int(stop.runs)} runs, ${int(stop.errors)} errors, ${int(stop.blocked)} blocked`,
    cost.sessionsWithCost > 0
      ? `Cost: $${cost.totalUSD.toFixed(2)} across ${int(cost.sessionsWithCost)} of ${int(sessions)} sessions`
      : "Cost: no cost data.",
    listings.count > 0
      ? `Skill listings: ${int(listings.count)} sent, ${int(listings.chars)} chars, est. ${int(listings.estTokens)} tokens (±25%), ${int(listings.resends)} re-sends (${int(listings.resendChars)} chars)`
      : "Skill listings: none.",
    "",
    "Top hooks by chars (est. tokens ±25%):",
    ...table([
      ["chars", "est. tokens", "runs", "sessions", "events", "command or key"],
      ...hooks.slice(0, 10).map((row) => [int(row.chars), int(row.estTokens), int(row.runs), int(row.sessions), clean(row.events.join(",")), label(row)]),
    ]),
    "",
    ...(invoked.length > 0
      ? [
          "Invoked skills by chars (est. tokens ±25%):",
          ...table([
            ["chars", "est. tokens", "runs", "sessions", "skill"],
            ...invoked.slice(0, 10).map((row) => [int(row.chars), int(row.estTokens), int(row.runs), int(row.sessions), clean(row.name)]),
          ]),
        ]
      : ["No invoked skills."]),
    "",
    footer,
  ].join("\n");
}
