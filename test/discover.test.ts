import { test } from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import fs, { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { findSubagents, findTranscripts, referencedSize } from "../src/discover.js";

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

// <proj>/<id>/ with one file in tool-results/, and things around it that must stay out of reach.
function sessionLayout(t: TestContext) {
  const base = tempDir(t);
  const proj = join(base, "proj-a");
  const session = join(proj, "s1");
  const inside = put(join(session, "tool-results", "out.txt"), "x".repeat(123));
  const outside = put(join(proj, "outside.txt"), "y".repeat(45));
  const sibling = put(join(proj, "s1-evil", "out.txt"), "z".repeat(67));
  return { base, proj, session, inside, outside, sibling };
}

// Records every stat and every open or read made through node:fs, including by named imports in src.
function spyFs(t: TestContext) {
  const stats: string[] = [];
  const reads: string[] = [];
  const spy = (target: object, name: string, log: string[]) => {
    const methods = target as Record<string, (...args: unknown[]) => unknown>;
    const real = methods[name]!;
    t.mock.method(methods, name, (...args: unknown[]) => {
      log.push(String(args[0]));
      return real.apply(target, args);
    });
  };
  for (const name of ["statSync", "lstatSync", "stat", "lstat"]) spy(fs, name, stats);
  for (const name of ["stat", "lstat"]) spy(fs.promises, name, stats);
  for (const name of ["openSync", "open", "readFileSync", "readFile", "createReadStream", "openAsBlob"]) spy(fs, name, reads);
  for (const name of ["open", "readFile"]) spy(fs.promises, name, reads);
  // native first: the proxy that replaces realpathSync forwards .native to the original.
  const resolved: string[] = [];
  spy(fs.realpathSync, "native", resolved);
  spy(fs, "realpathSync", resolved);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return { stats, reads, resolved };
}

// The calls that name something other than the session dir or a path under it.
const outsideOf = (session: string, paths: string[]) => paths.filter((path) => path !== session && !path.startsWith(session + sep));

// False, with the test skipped, where the platform forbids creating the link.
function link(t: TestContext, target: string, path: string, type: "junction" | "file"): boolean {
  try {
    symlinkSync(target, path, type);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EPERM" && code !== "EACCES" && code !== "ENOSYS") throw error;
    t.skip("cannot create links here (" + code + ")");
    return false;
  }
}

test("referencedSize stats a file inside the session dir and never reads it", (t) => {
  const { session, inside } = sessionLayout(t);
  const real = realpathSync.native(inside);
  const { stats, reads } = spyFs(t);
  for (const ref of [join("tool-results", "out.txt"), "tool-results/out.txt", inside]) {
    stats.length = 0;
    assert.equal(referencedSize(session, ref), 123, ref);
    // Not vacuous: the spy sees the stat, and it is on the real path.
    assert.deepEqual(stats, [real], ref);
  }
  assert.deepEqual(reads, [], "the referenced file was opened");
});

test("referencedSize never stats anything outside the session dir", (t) => {
  const { base, proj, session, outside, sibling } = sessionLayout(t);
  const { stats, reads, resolved } = spyFs(t);
  const refs = [
    "../outside.txt",
    "tool-results/../../outside.txt",
    outside,
    "../s1-evil/out.txt",
    sibling,
    // the session dir itself and above
    "",
    ".",
    session,
    "tool-results/..",
    "..",
    proj,
    base,
  ];
  for (const ref of refs) assert.equal(referencedSize(session, ref), undefined, JSON.stringify(ref));
  assert.deepEqual(stats, [], "stat outside the session dir");
  assert.deepEqual(reads, []);
  assert.deepEqual(outsideOf(session, resolved), [], "realpath outside the session dir");
});

test("referencedSize never resolves a UNC or device path", (t) => {
  const { session } = sessionLayout(t);
  const calls: string[] = [];
  const real = realpathSync.native;
  // Calls through only inside the session dir, so a failing run contacts no server.
  t.mock.method(fs.realpathSync, "native", (path: string) => {
    calls.push(path);
    if (outsideOf(session, [path]).length) throw new Error("outside");
    return real(path);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  const refs = [String.raw`\\host\share\x`, "//host/share/x", String.raw`\\?\UNC\host\s\x`, String.raw`\\.\pipe\name`];
  for (const ref of refs) {
    calls.length = 0;
    assert.equal(referencedSize(session, ref), undefined, ref);
    assert.ok(!calls.includes(ref), ref);
    // On POSIX a backslash is an ordinary filename character, so those refs stay inside the session dir.
    assert.deepEqual(outsideOf(session, calls), [], ref);
  }
});

test("referencedSize does not follow a junction or directory link out of the session dir", (t) => {
  const { proj, session } = sessionLayout(t);
  if (!link(t, join(proj, "s1-evil"), join(session, "escape"), "junction")) return;
  const { stats, reads } = spyFs(t);
  for (const ref of ["escape/out.txt", join(session, "escape", "out.txt"), "escape"]) {
    assert.equal(referencedSize(session, ref), undefined, ref);
  }
  assert.deepEqual(stats, [], "stat outside the session dir");
  assert.deepEqual(reads, []);
});

test("referencedSize does not follow a file symlink out of the session dir", (t) => {
  const { session, outside } = sessionLayout(t);
  if (!link(t, outside, join(session, "tool-results", "link.txt"), "file")) return;
  const { stats, reads } = spyFs(t);
  assert.equal(referencedSize(session, "tool-results/link.txt"), undefined);
  assert.deepEqual(stats, [], "stat outside the session dir");
  assert.deepEqual(reads, []);
});

test("referencedSize resolves a session dir that is itself reached through a link", (t) => {
  const { base, session, inside } = sessionLayout(t);
  const alias = join(base, "alias");
  if (!link(t, session, alias, "junction")) return;
  assert.equal(referencedSize(alias, "tool-results/out.txt"), 123);
  assert.equal(referencedSize(alias, inside), 123);
});

// macOS /var and a Windows 8.3 TEMP: the temp root is itself not a real path.
test("referencedSize accepts the link target spelling of a session dir under a non-canonical root", (t) => {
  const { base, proj } = sessionLayout(t);
  const via = join(base, "via");
  if (!link(t, proj, via, "junction")) return;
  const session = join(via, "s1");
  const alias = join(base, "alias");
  if (!link(t, session, alias, "junction")) return;
  const { stats, resolved } = spyFs(t);
  for (const ref of [join(via, "outside.txt"), join(via, "s1-evil", "out.txt")]) assert.equal(referencedSize(alias, ref), undefined, ref);
  assert.deepEqual(stats, [], "stat outside the session dir");
  assert.deepEqual(outsideOf(alias, resolved), [], "realpath outside the session dir");
  assert.equal(referencedSize(alias, join(session, "tool-results", "out.txt")), 123);
});

// Resolved by text, a relative target can name a dir the link does not lead to. Mocked: relative links need privileges on Windows.
test("referencedSize ignores a relative link target of the session dir", (t) => {
  const { proj, session } = sessionLayout(t);
  const other = put(join(proj, "other", "out.txt"), "z");
  t.mock.method(fs, "readlinkSync", () => "other");
  const { resolved } = spyFs(t);
  assert.equal(referencedSize(session, other), undefined);
  assert.deepEqual(outsideOf(session, resolved), [], "realpath outside the session dir");
});

test("referencedSize gives undefined for anything it cannot size", (t) => {
  const { proj, session, outside } = sessionLayout(t);
  for (const ref of ["tool-results/gone.txt", "tool-results", "bad\0name"]) {
    assert.equal(referencedSize(session, ref), undefined, JSON.stringify(ref));
  }
  const missing = join(proj, "no-session");
  for (const ref of ["tool-results/out.txt", outside, ""]) assert.equal(referencedSize(missing, ref), undefined, JSON.stringify(ref));
});

test("findSubagents lists agent transcripts", (t) => {
  const home = tempDir(t);
  const proj = join(home, ".claude", "projects", "proj-a");
  put(join(proj, "s1.jsonl"));
  const subagents = join(proj, "s1", "subagents");
  // Created out of order: code-unit order puts "B" before "a".
  const a = put(join(subagents, "agent-a1.jsonl"));
  const b = put(join(subagents, "agent-B2.jsonl"));
  for (const name of [
    "agent-a1.meta.json",
    "agent-a1.prefix.json",
    "agent-b2.orphaned-1.jsonl",
    "agent-b3.jsonl.orphaned-2",
    "agent-b4.superseded-3.jsonl",
    "notes.txt",
  ]) put(join(subagents, name));
  put(join(subagents, "nested", "agent-c1.jsonl"));
  mkdirSync(join(subagents, "folder.jsonl"));
  const [parent, ...rest] = findTranscripts({ home, configDir: "" });
  assert.deepEqual(rest, [], "findTranscripts must not list subagents");
  assert.deepEqual(findSubagents(parent!), [b, a]);
});

test("findSubagents gives nothing without a subagents dir", (t) => {
  const home = tempDir(t);
  const proj = join(home, ".claude", "projects", "proj-a");
  put(join(proj, "s1.jsonl"));
  put(join(proj, "s2.jsonl"));
  put(join(proj, "s2", "subagents")); // a file, not a directory
  for (const transcript of findTranscripts({ home, configDir: "" })) assert.deepEqual(findSubagents(transcript), []);
});
