#!/usr/bin/env node
import { Command } from "commander";
import { readFileSync } from "node:fs";
import { findTranscripts } from "./discover.js";
import { parseFile, type ParsedFile } from "./parse/records.js";
import { buildReport, formatSummary } from "./report.js";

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

await program.parseAsync();
