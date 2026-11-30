#!/usr/bin/env node
import { Command } from "commander";
import { readFileSync } from "node:fs";
import { findTranscripts } from "./discover.js";
import { parseFile, type ParsedFile } from "./parse/records.js";
import { buildReport, formatSummary } from "./report.js";
import { formatTimeline, timeline } from "./show.js";

const version = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;
  } catch {
    return "dev";
  }
})();

const program = new Command()
  .name("session-xray")
  .description("X-ray your Claude Code session transcripts. Read-only.")
  .version(version)
  .option("--since <date>", "only transcripts modified on or after this date")
  .option("--project <text>", "only projects whose directory name contains this text")
  .option("--json", "print the report as JSON (schemaVersion 1)")
  .action(async ({ since, project, json }: { since?: string; project?: string; json?: boolean }) => {
    const from = since === undefined ? -Infinity : Date.parse(since);
    if (Number.isNaN(from)) program.error(`error: invalid --since date: ${since}`);
    const needle = project?.toLowerCase() ?? "";
    const parsed: ParsedFile[] = [];
    // One at a time, so a large history does not open every file at once.
    for (const t of findTranscripts()) {
      if (t.mtimeMs >= from && t.project.toLowerCase().includes(needle)) parsed.push(await parseFile(t.file));
    }
    const report = buildReport(parsed);
    console.log(json ? JSON.stringify({ schemaVersion: 1, ...report }, null, 2) : formatSummary(report));
  });

program
  .command("show <session>")
  .description("print one session's timeline (session id or unique prefix)")
  .action(async (id: string) => {
    const all = findTranscripts();
    const exact = all.find((t) => t.sessionId === id);
    const matches = exact ? [exact] : all.filter((t) => t.sessionId.startsWith(id));
    // Neither message may carry a file path or project name.
    if (matches.length > 1) program.error(`error: ambiguous session id ${id}: ${matches.length} sessions match`);
    const [match] = matches;
    if (!match) program.error(`error: no session matches ${id}`);
    console.log(formatTimeline(match.sessionId, timeline(await parseFile(match.file))));
  });

await program.parseAsync();
