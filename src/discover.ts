import { readdirSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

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

// By path text alone: true if path is below dir.
function isUnder(dir: string, path: string): boolean {
  const inside = relative(dir, path);
  return inside !== "" && !inside.startsWith("..") && !isAbsolute(inside);
}

// The texts that name a trusted dir: as given, its real path and, if it is a link, the link's target.
// The target can differ from both (macOS /var, a Windows 8.3 TEMP).
function spellings(dir: string, real: string): string[] {
  try {
    const to = readlinkSync(dir);
    // A relative target resolved by text can name a dir the link does not lead to.
    return isAbsolute(to) ? [dir, real, resolve(to)] : [dir, real];
  } catch {
    return [dir, real]; // not a link
  }
}

// Size of a file that a transcript refers to, only if it is inside the session directory.
// The ref is transcript text: the file is only stat'ed, never opened.
export function referencedSize(sessionDir: string, ref: string): number | undefined {
  try {
    const base = resolve(sessionDir);
    const path = resolve(base, ref);
    const realBase = realpathSync.native(base);
    // Text check first: merely resolving a UNC or pipe path contacts its server.
    if (!spellings(base, realBase).some((dir) => isUnder(dir, path))) return undefined;
    // Then again on the real path: a link inside the session dir may point out of it.
    const target = realpathSync.native(path);
    if (!isUnder(realBase, target)) return undefined;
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
