import type { ParsedFile } from "./parse/records.js";

export interface Skills {
  listings: { count: number; chars: number; estTokens: number; resends: number; resendChars: number };
  invoked: { name: string; runs: number; chars: number; estTokens: number; sessions: number }[];
}

export function skills(files: ParsedFile[]): Skills {
  throw new Error("not implemented");
}
