#!/usr/bin/env node
import { Command } from "commander";
import { readFileSync, writeSync } from "node:fs";
import { findTranscripts, type Transcript } from "./discover.js";
import { parseTranscripts } from "./parse/records.js";
import { redactReport, redactSession, redactTimeline } from "./redact.js";
import { buildReport, clean, formatSummary } from "./report.js";
import { formatTimeline, timeline } from "./show.js";
import { formatVersionWarning, versions, type Versions } from "./version.js";

const version = (() => {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;
  } catch {
    return "dev";
  }
})();

// Read from argv, not the parsed options: commander's usage errors fire before parsing ends. Errs towards redacting.
const redact = process.argv.slice(2).some((arg) => arg === "--redact" || arg.startsWith("--redact="));

// A reader that closes early (`| head`) is a normal end, not a crash.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EPIPE") process.exit();
    throw error;
  });
}

// Asynchronous crashes bypass the catch around parseAsync, and their reports carry paths too.
if (redact) {
  const crash = () => {
    try {
      writeSync(2, "error: unexpected failure\n");
    } finally {
      process.exit(1);
    }
  };
  process.on("uncaughtException", crash);
  process.on("unhandledRejection", crash);
}

// The tool's own errors. Not program.error: under --redact its text is replaced below.
function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

// A session id as printed.
const name = (id: string) => (redact ? redactSession(id) : clean(id));

function warnSkipped(t: Transcript, code: string, subagent: boolean): void {
  console.error(`warning: skipped ${subagent ? "subagent of" : "session"} ${name(t.sessionId)}: cannot read it (${code})`);
}

// Takes the unredacted versions: it hashes for itself.
function warnVersions(v: Versions, sessions: number): void {
  const warning = formatVersionWarning(v, redact, sessions);
  if (warning) console.error(warning);
}

const program = new Command()
  .name("session-xray")
  .description("X-ray your Claude Code session transcripts. Read-only.")
  .version(version)
  // Commander's usage errors echo what was typed. Set before .command(), so that show inherits it.
  .configureOutput({ outputError: (message, write) => write(redact ? "error: invalid command line\n" : message) })
  .option("--redact", "hash commands, skill and session names; drop paths and prompts, for sharing")
  .option("--since <date>", "only transcripts modified on or after this date")
  .option("--project <text>", "only projects whose directory name contains this text")
  .option("--json", "print the report as JSON (schemaVersion 1)")
  .action(async ({ since, project, json }: { since?: string; project?: string; json?: boolean }) => {
    const from = since === undefined ? -Infinity : Date.parse(since);
    if (Number.isNaN(from)) fail(redact ? "error: invalid --since date" : `error: invalid --since date: ${since}`);
    const needle = project?.toLowerCase() ?? "";
    const list = findTranscripts().filter((t) => t.mtimeMs >= from && t.project.toLowerCase().includes(needle));
    const parsed = await parseTranscripts(list, warnSkipped);
    const full = buildReport(parsed);
    const report = redact ? redactReport(full) : full;
    warnVersions(full.versions, full.sessions);
    console.log(json ? JSON.stringify({ schemaVersion: 1, redacted: redact, ...report }, null, 2) : formatSummary(report));
  });

program
  .command("show <session>")
  .description("print one session's timeline (session id or unique prefix)")
  .action(async (id: string) => {
    const all = findTranscripts();
    const exact = all.find((t) => t.sessionId === id);
    const matches = exact ? [exact] : all.filter((t) => t.sessionId.startsWith(id));
    // Neither message may carry a file path or project name.
    if (matches.length > 1) fail(redact ? `error: ambiguous session id: ${matches.length} sessions match` : `error: ambiguous session id ${id}: ${matches.length} sessions match`);
    const [match] = matches;
    if (!match) fail(redact ? "error: no session matches the given id" : `error: no session matches ${id}`);
    // The session first, then its subagents.
    const parsed = await parseTranscripts([match],(t, code, subagent) => {
      if (subagent) return warnSkipped(t, code, subagent);
      fail(redact ? `error: cannot read session (${code})` : `error: cannot read session ${clean(t.sessionId)} (${code})`);
    });
    warnVersions(versions(parsed), 1);
    const label = name(match.sessionId);
    parsed.forEach((file, i) => {
      const events = timeline(file);
      if (i) console.log();
      console.log(formatTimeline(i ? `${label} subagent ${i}` : label, redact ? redactTimeline(events) : events));
    });
  });

try {
  await program.parseAsync();
} catch (error) {
  // A crash report would carry paths or transcript text.
  if (!redact) throw error;
  fail("error: unexpected failure");
}
