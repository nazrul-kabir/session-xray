import { readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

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
        if (!isTranscript(name)) continue;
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

const isTranscript = (name: string) => name.endsWith(".jsonl") && !name.includes(".orphaned-") && !name.includes(".superseded-");

// Entry names, or none if dir is not a readable directory.
function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

// Size of a file that a transcript refers to, only if it is inside the session directory.
// The ref is transcript text: the file is only stat'ed, never opened.
export function referencedSize(sessionDir: string, ref: string): number | undefined {
  try {
    const path = resolve(sessionDir, ref);
    // Resolving a UNC path contacts its server, so one outside the session dir is not even resolved.
    if (/^[\/]{2}/.test(path) && !path.startsWith(resolve(sessionDir) + sep)) return undefined;
    const target = realpathSync.native(path);
    const inside = relative(realpathSync.native(sessionDir), target);
    if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) return undefined;
    const stat = statSync(target);
    return stat.isFile() ? stat.size : undefined;
  } catch {
    return undefined;
  }
}

// The subagent transcripts of one session.
export function findSubagents(t: Transcript): string[] {
  const dir = join(dirname(t.file), t.sessionId, "subagents");
  return list(dir)
    .filter(isTranscript)
    .map((name) => join(dir, name))
    .filter((file) => {
      try {
        return statSync(file).isFile();
      } catch {
        return false;
      }
    })
    .sort();
}
