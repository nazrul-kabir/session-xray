import type { ParsedFile } from "./parse/records.js";

export interface Versions {
  tested: { min: string; max: string };
  seen: Record<string, number>;
  outsideSessions: number;
}

export const TESTED = { min: "", max: "" };

export function inTestedRange(_v: string): boolean {
  throw new Error("not implemented");
}

export function versions(_files: ParsedFile[]): Versions {
  throw new Error("not implemented");
}

// sessions: how many sessions were looked at (the "of <m>" in the warning).
export function formatVersionWarning(_v: Versions, _redact: boolean, _sessions: number): string | null {
  throw new Error("not implemented");
}
