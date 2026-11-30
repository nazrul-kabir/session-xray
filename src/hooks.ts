import type { ParsedFile } from "./parse/records.js";

export interface HookRow {
  source: "hook_success" | "additional_context";
  key: string;
  events: string[];
  runs: number;
  chars: number;
  estTokens: number;
  sessions: number;
}

// Code-unit order, not localeCompare: output must not depend on the machine's locale.
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function aggregateHooks(files: ParsedFile[]): HookRow[] {
  const rows = new Map<string, { source: HookRow["source"]; key: string; events: Set<string>; runs: number; chars: number; files: Set<string> }>();
  for (const { file, records } of files) {
    for (const r of records) {
      if (r.kind !== "hook_success" && r.kind !== "hook_additional_context") continue;
      const [source, key, chars] =
        r.kind === "hook_success"
          ? (["hook_success", r.command, r.content.length] as const)
          : (["additional_context", r.hookName ?? r.hookEvent ?? "unknown", r.content.join("").length] as const);
      const id = JSON.stringify([source, key]);
      const row = rows.get(id) ?? { source, key, events: new Set<string>(), runs: 0, chars: 0, files: new Set<string>() };
      rows.set(id, row);
      if (r.hookEvent !== undefined) row.events.add(r.hookEvent);
      row.runs++;
      row.chars += chars;
      row.files.add(file);
    }
  }
  return [...rows.values()]
    .map(({ source, key, events, runs, chars, files }) => ({
      source,
      key,
      events: [...events].sort(),
      runs,
      chars,
      estTokens: Math.round(chars / 4),
      sessions: files.size,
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
  throw new Error("not implemented");
}
