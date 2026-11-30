import { basename } from "node:path";
import type { ParsedFile, Rec } from "./parse/records.js";

export interface HookRow {
  source: "hook_success" | "additional_context";
  key: string;
  events: string[];
  runs: number;
  chars: number;
  estTokens: number;
  sessions: number;
  capped: number;
  cappedBytes: number;
}

// Code-unit order, not localeCompare: output must not depend on the machine's locale.
export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

// Claude Code caps the hook output that reaches context.
export const OUTPUT_CAP = 10_000;

// Source, key and size of one hook record; shared with the session timeline.
export function hookEntry(r: Extract<Rec, { kind: "hook_success" | "hook_additional_context" }>) {
  return r.kind === "hook_success"
    ? { source: "hook_success" as const, key: r.command, chars: r.content.length }
    : { source: "additional_context" as const, key: r.hookName ?? r.hookEvent ?? "unknown", chars: r.content.join("").length };
}

export function aggregateHooks(files: ParsedFile[]): HookRow[] {
  const rows = new Map<string, { source: HookRow["source"]; key: string; events: Set<string>; runs: number; chars: number; files: Set<string>; capped: number; cappedBytes: number }>();
  for (const { file, parent, records } of files) {
    for (const r of records) {
      if (r.kind !== "hook_success" && r.kind !== "hook_additional_context") continue;
      const { source, key, chars } = hookEntry(r);
      const id = JSON.stringify([source, key]);
      const row = rows.get(id) ?? { source, key, events: new Set<string>(), runs: 0, chars: 0, files: new Set<string>(), capped: 0, cappedBytes: 0 };
      rows.set(id, row);
      if (r.hookEvent !== undefined) row.events.add(r.hookEvent);
      row.runs++;
      row.chars += chars;
      row.files.add(parent ?? file);
      if (r.kind === "hook_success" && (r.content.length >= OUTPUT_CAP || r.outputPath !== undefined)) {
        row.capped++;
        row.cappedBytes += r.outputSize ?? 0;
      }
    }
  }
  return [...rows.values()]
    .map(({ source, key, events, runs, chars, files, capped, cappedBytes }) => ({
      source,
      key,
      events: [...events].sort(),
      runs,
      chars,
      estTokens: Math.round(chars / 4),
      sessions: files.size,
      capped,
      cappedBytes,
    }))
    .sort((a, b) => b.chars - a.chars || compare(a.key, b.key) || compare(a.source, b.source));
}

export interface StopHooks {
  summaries: number;
  runs: number;
  errors: number;
  blocked: number;
  commands: { command: string; runs: number }[];
}

export function stopHooks(files: ParsedFile[]): StopHooks {
  let summaries = 0;
  let runs = 0;
  let errors = 0;
  let blocked = 0;
  const commands = new Map<string, number>();
  for (const { records } of files) {
    for (const r of records) {
      if (r.kind !== "stop_hook_summary") continue;
      summaries++;
      runs += r.hookCount;
      errors += r.hookErrors.length;
      if (r.preventedContinuation) blocked++;
      for (const c of r.commands) commands.set(c, (commands.get(c) ?? 0) + 1);
    }
  }
  return {
    summaries,
    runs,
    errors,
    blocked,
    commands: [...commands]
      .map(([command, runs]) => ({ command, runs }))
      .sort((a, b) => b.runs - a.runs || compare(a.command, b.command)),
  };
}

export type RefireCause = "startup" | "resume" | "compact" | "clear" | "unknown";

export interface Refire {
  session: string;
  runs: number;
  compactions: number;
  causes: Record<RefireCause, number>;
  events: { cause: RefireCause; boundary: { index: number; trigger?: string } | null }[];
}

const CAUSES: readonly string[] = ["startup", "resume", "compact", "clear"] satisfies RefireCause[];

export function refires(files: ParsedFile[]): Refire[] {
  const result: Refire[] = [];
  for (const { file, records } of files) {
    const causes: Refire["causes"] = { startup: 0, resume: 0, compact: 0, clear: 0, unknown: 0 };
    const events: Refire["events"] = [];
    let compactions = 0;
    let boundary: Refire["events"][number]["boundary"] = null;
    for (const r of records) {
      if (r.kind === "compact_boundary") {
        boundary = { index: ++compactions, trigger: r.trigger };
      } else if (r.kind === "hook_success" && r.hookEvent === "SessionStart") {
        const [event, suffix = ""] = r.hookName?.split(/:(.*)/s) ?? [];
        const cause = event === "SessionStart" && CAUSES.includes(suffix) ? (suffix as RefireCause) : "unknown";
        causes[cause]++;
        events.push({ cause, boundary });
      }
    }
    if (events.length > 0) result.push({ session: basename(file, ".jsonl"), runs: events.length, compactions, causes, events });
  }
  return result.sort((a, b) => b.runs - a.runs || compare(a.session, b.session));
}
