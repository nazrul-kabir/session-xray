// Runs the CLI against a throwaway HOME and config dir, shared by the CLI test files.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

// Temp HOME and config dir, so the real ~/.claude is never read. projects: false leaves the config empty.
export function sandbox(t: TestContext, { projects = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "session-xray-cli-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const home = join(dir, "home");
  const config = join(dir, "config");
  mkdirSync(home);
  mkdirSync(config);
  for (let n = 1; projects && n <= 15; n++) {
    const [project, mtime] = n <= 8 ? ["proj-alpha", "2026-01-01"] : ["proj-beta", "2026-06-01"];
    const name = `session-${String(n).padStart(2, "0")}.jsonl`;
    const target = join(config, "projects", project, name);
    mkdirSync(join(config, "projects", project), { recursive: true });
    copyFileSync(join(root, "test", "fixtures", "sessions", name), target);
    utimesSync(target, new Date(mtime), new Date(mtime));
  }
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: config };
  // preload: extra modules imported before the CLI.
  const spawn = (args: string[], extra: Record<string, string> = {}, preload: string[] = []) =>
    spawnSync(process.execPath, ["--import", "tsx", ...preload.flatMap((p) => ["--import", p]), "src/cli.ts", ...args], {
      cwd: root,
      encoding: "utf8",
      env: { ...env, ...extra },
    });
  const run = (...args: string[]) => spawn(args);
  return { dir, run, spawn };
}
