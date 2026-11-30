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

export function aggregateHooks(files: ParsedFile[]): HookRow[] {
  throw new Error("not implemented");
}
