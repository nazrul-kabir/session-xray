import { compare } from "./hooks.js";
import type { ParsedFile } from "./parse/records.js";
import { redactVersion } from "./redact.js";
import { clean, int } from "./report.js";

export interface Versions {
  tested: { min: string; max: string };
  seen: Record<string, number>;
  outsideSessions: number;
}

export const TESTED = { min: "2.1.286", max: "2.1.332" };

const parts = (v: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);

// Numeric per part; non-semver strings go last.
function order(a: string, b: string): number {
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return x ? -1 : y ? 1 : compare(a, b);
  return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
}

export function inTestedRange(v: string): boolean {
  return parts(v) !== undefined && order(v, TESTED.min) >= 0 && order(v, TESTED.max) <= 0;
}

export function versions(files: ParsedFile[]): Versions {
  // A Map, because the keys come from the file and could be "__proto__" or "constructor".
  const seen = new Map<string, number>();
  let outsideSessions = 0;
  // A subagent's versions count as its parent session's.
  const sessions = new Map<string, Set<string>>();
  for (const { file, parent, records, unknown } of files) {
    const own = sessions.get(parent ?? file) ?? new Set<string>();
    sessions.set(parent ?? file, own);
    for (const counts of Object.values(unknown)) for (const v of Object.keys(counts)) if (v !== "none") own.add(v);
    for (const { version } of records) if (version !== undefined) own.add(version);
  }
  for (const own of sessions.values()) {
    for (const v of own) seen.set(v, (seen.get(v) ?? 0) + 1);
    if ([...own].some((v) => !inTestedRange(v))) outsideSessions++;
  }
  return { tested: { ...TESTED }, seen: Object.fromEntries([...seen].sort(([a], [b]) => order(a, b))), outsideSessions };
}

// sessions: how many sessions were looked at (the "of <m>" in the warning).
export function formatVersionWarning(v: Versions, redact: boolean, sessions: number): string | null {
  if (v.outsideSessions === 0) return null;
  const outside = Object.keys(v.seen)
    .filter((version) => !inTestedRange(version))
    .slice(0, 5)
    .map(redact ? redactVersion : clean);
  return `warning: ${int(v.outsideSessions)} of ${int(sessions)} sessions were written by Claude Code versions outside the tested range ${v.tested.min}–${v.tested.max} (${outside.join(", ")}); results may be incomplete.`;
}
