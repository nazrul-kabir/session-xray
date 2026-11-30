import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { findTranscripts } from "../src/discover.js";

// Never let a fallback reach a real config dir.
delete process.env.CLAUDE_CONFIG_DIR;

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "session-xray-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(file: string, text = "{}\n"): string {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

const files = (env: { home: string; configDir: string }) => findTranscripts(env).map((x) => x.file);

test("finds jsonl files one level under projects", (t) => {
  const home = tempDir(t);
  const root = join(home, ".claude", "projects");
  // created out of order to check the sort
  const c = put(join(root, "proj-b", "c.jsonl"));
  const b = put(join(root, "proj-a", "b.jsonl"));
  const a = put(join(root, "proj-a", "a.jsonl"));
  assert.deepEqual(files({ home, configDir: "" }), [a, b, c]);
});

test("skips orphaned and superseded files", (t) => {
  const home = tempDir(t);
  const proj = join(home, ".claude", "projects", "proj-a");
  const keep = put(join(proj, "keep.jsonl"));
  put(join(proj, "a.orphaned-1.jsonl"));
  put(join(proj, "b.jsonl.superseded-2"));
  put(join(proj, "c.superseded-3.jsonl"));
  put(join(proj, "d.jsonl.orphaned-4"));
  assert.deepEqual(files({ home, configDir: "" }), [keep]);
});

test("ignores subagents folder, root-level files and non-jsonl", (t) => {
  const home = tempDir(t);
  const root = join(home, ".claude", "projects");
  const keep = put(join(root, "proj-a", "s1.jsonl"));
  put(join(root, "root-level.jsonl"));
  put(join(root, "proj-a", "s1", "subagents", "agent-1.jsonl"));
  put(join(root, "proj-a", "s1", "nested.jsonl"));
  put(join(root, "proj-a", "notes.txt"));
  put(join(root, "proj-a", "s2.json"));
  mkdirSync(join(root, "proj-a", "folder.jsonl"));
  assert.deepEqual(files({ home, configDir: "" }), [keep]);
});

test("includes CLAUDE_CONFIG_DIR projects", (t) => {
  const base = tempDir(t);
  const home = join(base, "home");
  const configDir = join(base, "config");
  const h = put(join(home, ".claude", "projects", "proj-h", "h.jsonl"));
  const c = put(join(configDir, "projects", "proj-c", "c.jsonl"));
  // sorted by path across both roots, not by scan order
  assert.deepEqual(files({ home, configDir }), [c, h]);
});

test("does not double-count when configDir is home/.claude", (t) => {
  const base = tempDir(t);
  const home = join(base, "home");
  const file = put(join(home, ".claude", "projects", "proj-a", "s1.jsonl"));
  assert.deepEqual(files({ home, configDir: join(home, ".claude") }), [file]);
  // same directory reached through a link: only realpath can tell
  const link = join(base, "link");
  symlinkSync(join(home, ".claude"), link, "junction");
  assert.equal(findTranscripts({ home, configDir: link }).length, 1);
});

test("missing roots give an empty list", (t) => {
  const base = tempDir(t);
  assert.deepEqual(findTranscripts({ home: join(base, "no-home"), configDir: join(base, "no-config") }), []);
});

test("skips unreadable roots and entries without throwing", (t) => {
  const base = tempDir(t);
  const home = join(base, "home");
  const configDir = join(base, "config");
  put(join(configDir, "projects")); // a root that is a file, not a directory
  const root = join(home, ".claude", "projects");
  const keep = put(join(root, "proj-a", "s1.jsonl"));
  // dangling links: stat/readdir on them fails
  symlinkSync(join(base, "gone"), join(root, "proj-a", "dangling.jsonl"), "junction");
  symlinkSync(join(base, "gone"), join(root, "proj-dangling"), "junction");
  assert.deepEqual(files({ home, configDir }), [keep]);
});

test("fills project, sessionId, size, mtimeMs", (t) => {
  const home = tempDir(t);
  const file = put(join(home, ".claude", "projects", "proj-a", "abc-123.jsonl"), '{"a":1}\n');
  const when = new Date("2026-01-02T03:04:05Z");
  utimesSync(file, when, when);
  assert.deepEqual(findTranscripts({ home, configDir: "" }), [
    { file, project: "proj-a", sessionId: "abc-123", size: 8, mtimeMs: statSync(file).mtimeMs },
  ]);
});
