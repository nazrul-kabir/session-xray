import { compare } from "./hooks.js";
import type { ParsedFile } from "./parse/records.js";

export interface Skills {
  listings: { count: number; chars: number; estTokens: number; resends: number; resendChars: number };
  invoked: { name: string; runs: number; chars: number; estTokens: number; sessions: number }[];
}

export function skills(files: ParsedFile[]): Skills {
  const listings = { count: 0, chars: 0, estTokens: 0, resends: 0, resendChars: 0 };
  const rows = new Map<string, { runs: number; chars: number; files: Set<string> }>();
  for (const { file, parent, records } of files) {
    for (const r of records) {
      if (r.kind === "skill_listing") {
        listings.count++;
        listings.chars += r.content.length;
        if (r.isInitial === false) {
          listings.resends++;
          listings.resendChars += r.content.length;
        }
      } else if (r.kind === "invoked_skills") {
        for (const { name, content } of r.skills) {
          const row = rows.get(name) ?? { runs: 0, chars: 0, files: new Set<string>() };
          rows.set(name, row);
          row.runs++;
          row.chars += content.length;
          row.files.add(parent ?? file);
        }
      }
    }
  }
  listings.estTokens = Math.round(listings.chars / 4);
  return {
    listings,
    invoked: [...rows]
      .map(([name, { runs, chars, files }]) => ({ name, runs, chars, estTokens: Math.round(chars / 4), sessions: files.size }))
      .sort((a, b) => b.chars - a.chars || compare(a.name, b.name)),
  };
}
