import { readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface Transcript {
  file: string;
  project: string;
  sessionId: string;
  size: number;
  mtimeMs: number;
}

export function findTranscripts(env?: { home?: string; configDir?: string }): Transcript[] {
  const home = env?.home ?? homedir();
  const configDir = env?.configDir ?? process.env.CLAUDE_CONFIG_DIR;
  const dirs = [join(home, ".claude", "projects")];
  if (configDir) dirs.push(join(configDir, "projects"));

  const roots = new Map<string, string>(); // real path -> path as given
  for (const dir of dirs) {
    try {
      const real = realpathSync.native(dir);
      if (!roots.has(real)) roots.set(real, dir);
    } catch {
      // missing or unreadable root
    }
  }

  const found: Transcript[] = [];
  for (const root of roots.values()) {
    for (const project of list(root)) {
      for (const name of list(join(root, project))) {
        if (!name.endsWith(".jsonl") || name.includes(".orphaned-") || name.includes(".superseded-")) continue;
        const file = join(root, project, name);
        try {
          const stat = statSync(file);
          if (!stat.isFile()) continue;
          found.push({ file, project, sessionId: name.slice(0, -".jsonl".length), size: stat.size, mtimeMs: stat.mtimeMs });
        } catch {
          // unreadable entry
        }
      }
    }
  }
  return found.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
}

// Entry names, or none if dir is not a readable directory.
function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

// Size of a file that a transcript refers to, only if it is inside the session directory.
export function referencedSize(sessionDir: string, ref: string): number | undefined {
  throw new Error("not implemented");
}
