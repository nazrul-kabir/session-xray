import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn as spawnAsync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sandbox } from "./sandbox.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkgPath = join(root, "package.json");
const readJson = (path: string) => JSON.parse(readFileSync(path, "utf8"));
const cli = (...args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { cwd: root, encoding: "utf8" });

test("package.json has the required shape", () => {
  assert.equal(existsSync(pkgPath), true);
  const pkg = readJson(pkgPath);

  assert.equal(pkg.name, "session-xray");
  assert.equal(pkg.version, "1.0.0");
  assert.equal(pkg.scripts?.prepublishOnly, "npm run build && npm test");
  assert.deepEqual(pkg.repository, { type: "git", url: "git+https://github.com/nazrul-kabir/session-xray.git" });
  assert.equal(pkg.type, "module");
  assert.deepEqual(pkg.bin, { "session-xray": "dist/cli.js" });
  assert.deepEqual(pkg.files, ["dist", "README.md", "LICENSE"]);
  assert.equal(pkg.engines?.node, ">=20");
  assert.equal(pkg.license, "MIT");

  assert.equal(pkg.scripts?.build, "tsc -p .");
  assert.equal(pkg.scripts?.typecheck, "tsc -p . --noEmit");
  assert.equal(pkg.scripts?.test, 'node --import tsx --test "test/**/*.test.ts"');
  assert.equal(pkg.scripts?.dev, "tsx src/cli.ts");

  assert.deepEqual(pkg.dependencies, { commander: "^14.0.3" });
  assert.equal(pkg.devDependencies?.typescript, "^7.0.2");
  assert.equal(pkg.devDependencies?.tsx, "^4.23.15");
  assert.equal(pkg.devDependencies?.["@types/node"], "^26.6.6");
  assert.doesNotMatch(JSON.stringify(pkg), /vitest|yaml|zod|picocolors/);
});

test("tsconfig.json matches the hook-xray scaffold", () => {
  const path = join(root, "tsconfig.json");
  assert.equal(existsSync(path), true);
  assert.deepEqual(readJson(path), {
    compilerOptions: {
      target: "ES2022",
      module: "NodeNext",
      moduleResolution: "NodeNext",
      outDir: "dist",
      rootDir: "src",
      strict: true,
      esModuleInterop: true,
      skipLibCheck: true,
      types: ["node"],
      declaration: false,
      sourceMap: false,
    },
    include: ["src"],
  });
});

test("package-lock.json exists", () => {
  assert.equal(existsSync(join(root, "package-lock.json")), true);
});

test("--version prints the package.json version", () => {
  const res = cli("--version");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout.trim(), readJson(pkgPath).version);
});

test("--help mentions session-xray", () => {
  const res = cli("--help");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /session-xray/);
});

// Runs the CLI, expects success and the given session count in the header (0 means the empty summary).
function summary(run: ReturnType<typeof sandbox>["run"], sessions: number, ...args: string[]) {
  const res = run(...args);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, sessions === 0 ? /No sessions found/ : new RegExp(`^session-xray: ${sessions} sessions,`, "m"));
  return res.stdout;
}

test("default run prints the fixture summary", (t) => {
  const { dir, run } = sandbox(t);
  const entries = () => (readdirSync(dir, { recursive: true }) as string[]).sort();
  const before = entries();
  const out = summary(run, 15);
  assert.match(out, /427,462/);
  assert.match(out, /session-11/);
  assert.deepEqual(entries(), before, "the CLI must not write files");
});

test("--project filters by project dir name", (t) => {
  const { run } = sandbox(t);
  assert.match(summary(run, 7, "--project", "BETA"), /session-11/);
  summary(run, 8, "--project", "alpha");
  summary(run, 0, "--project", "config"); // in every file path, in no project name
});

test("--since filters by mtime", (t) => {
  const { run } = sandbox(t);
  summary(run, 7, "--since", "2026-03-01");
  summary(run, 7, "--since", "2026-06-01"); // inclusive
  summary(run, 15, "--since", "2025-01-01");
});

test("filters combine", (t) => {
  const { run } = sandbox(t);
  summary(run, 0, "--project", "alpha", "--since", "2026-03-01");
});

test("--since rejects a bad date", (t) => {
  const { run } = sandbox(t);
  const res = run("--since", "not-a-date");
  assert.notEqual(res.status, 0);
  assert.match(res.stderr, /not-a-date|date/i);
  assert.doesNotMatch(res.stderr, /unknown option/);
  assert.equal(res.stdout, "");
});

test("empty config prints the empty summary", (t) => {
  const { run } = sandbox(t, { projects: false });
  summary(run, 0);
});

test("--help lists the filters", () => {
  const res = cli("--help");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /--since/);
  assert.match(res.stdout, /--project/);
});

// Runs the CLI with --json, expects success and returns stdout with its parsed value.
function json(run: ReturnType<typeof sandbox>["run"], ...args: string[]) {
  const res = run("--json", ...args);
  assert.equal(res.status, 0, res.stderr);
  return { out: res.stdout, report: JSON.parse(res.stdout) };
}

const jsonKeys = ["schemaVersion", "redacted", "sessions", "window", "tokenEstimate", "totals", "hooks", "stopHooks", "refires", "cost", "skills", "versions", "subagents"];

test("--json prints schemaVersion 1 first", (t) => {
  const { run } = sandbox(t);
  const { out, report } = json(run);
  assert.equal(Object.keys(report)[0], "schemaVersion");
  assert.equal(report.schemaVersion, 1);
  assert.equal(report.redacted, false);
  assert.deepEqual(Object.keys(report), jsonKeys);
  // Two-space indent, one trailing newline, nothing else on stdout.
  assert.equal(out, `${JSON.stringify(report, null, 2)}\n`);
});

test("--json carries the fixture numbers", (t) => {
  const { run } = sandbox(t);
  const { report } = json(run);
  assert.equal(report.sessions, 15);
  assert.equal(report.totals.chars, 427462);
  assert.equal(report.refires[0].session, "session-11");
  assert.equal(report.refires[0].runs, 30);
  assert.equal(report.stopHooks.blocked, 0);
  assert.equal(report.cost.sessionsWithCost, 10);
  assert.equal(report.hooks.length, 4);
  assert.equal(report.skills?.listings.resends, 3);
  assert.equal(report.skills?.invoked.length, 2);
  for (const row of report.hooks) {
    assert.deepEqual(Object.keys(row), ["source", "key", "events", "runs", "chars", "estTokens", "sessions", "capped", "cappedBytes"]);
  }
});

test("--json is stable", (t) => {
  const { run } = sandbox(t);
  assert.equal(json(run).out, json(run).out);
});

test("--json with filters and with nothing found", (t) => {
  const { run } = sandbox(t);
  assert.equal(json(run, "--project", "BETA").report.sessions, 7);
  assert.equal(json(run, "--since", "2026-03-01").report.sessions, 7);

  const { report } = json(run, "--project", "alpha", "--since", "2026-03-01");
  assert.deepEqual(Object.keys(report), jsonKeys);
  assert.equal(report.sessions, 0);
  assert.equal(report.window, null);
  assert.deepEqual(report.totals, { runs: 0, chars: 0, estTokens: 0 });
  assert.deepEqual(report.hooks, []);
  assert.deepEqual(report.refires, []);
  assert.deepEqual(report.stopHooks.commands, []);
  assert.deepEqual(report.cost.sessions, []);
  assert.equal(report.skills?.listings.count, 0);
  assert.deepEqual(report.skills?.invoked, []);
});

// Relative paths of everything in the sandbox, to check nothing was written.
const entries = (dir: string) => (readdirSync(dir, { recursive: true }) as string[]).sort();

// No file paths or project directory names in anything `show` prints.
function assertNoPaths(text: string, dir: string) {
  for (const secret of [dir, "proj-alpha", "proj-beta", ".jsonl"]) assert.ok(!text.includes(secret), `leaked ${secret}`);
}

test("show prints a session timeline", (t) => {
  const { dir, run } = sandbox(t);
  const before = entries(dir);
  const res = run("show", "session-08");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^session-08: 15 hook runs, 4 compactions, 6 skill listings\r?\n/);
  assert.match(res.stdout, /391,337 -> 15,663/);
  assertNoPaths(res.stdout, dir);
  assert.deepEqual(entries(dir), before, "the CLI must not write files");
});

test("show accepts a unique prefix and prefers an exact id", (t) => {
  const { dir, run } = sandbox(t);
  const show = (id: string) => {
    const res = run("show", id);
    assert.equal(res.status, 0, res.stderr);
    return res.stdout;
  };
  assert.match(show("session-11"), /^session-11: 30 hook runs, 9 compactions, 10 skill listings\r?\n/);

  const copy = (from: string, to: string) =>
    copyFileSync(join(root, "test", "fixtures", "sessions", from), join(dir, "config", "projects", "proj-beta", to));
  copy("session-08.jsonl", "fake-unique-id.jsonl");
  copy("session-08.jsonl", "session-1.jsonl");
  assert.match(show("fake-uni"), /^fake-unique-id: 15 hook runs,/);
  assert.match(show("session-1"), /^session-1: 15 hook runs,/);
});

test("show rejects unknown and ambiguous ids", (t) => {
  const { dir, run } = sandbox(t);
  const rejected = (id: string) => {
    const res = run("show", id);
    assert.notEqual(res.status, 0);
    assert.equal(res.stdout, "");
    assertNoPaths(res.stderr, dir);
    return res.stderr;
  };
  assert.match(rejected("nope"), /nope/);
  const ambiguous = rejected("session-0");
  assert.match(ambiguous, /ambiguous/i);
  assert.match(ambiguous, /\b9\b/);
});

test("--help lists show", () => {
  const res = cli("--help");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /^\s+show\b.*<session>/m);
});

const readmePath = join(root, "README.md");
function readme() {
  assert.ok(existsSync(readmePath), "README.md must exist at the repo root");
  return readFileSync(readmePath, "utf8").replace(/\r\n/g, "\n");
}

test("README documents usage", () => {
  const text = readme();
  for (const needle of ["npx session-xray", "--since", "--project", "--json", "±25%", "cleanupPeriodDays", "cost-state", "--redact", "SHA-256"]) {
    assert.ok(text.includes(needle), `README is missing ${needle}`);
  }
  for (const pattern of [/\bshow\b/, /hooks/i, /skills/i, /read-only/i, /\blocal/i, /network/i, /Node(\.js)?\s*(>=\s*)?20/i, /chars\s*\/\s*4/i]) {
    assert.match(text, pattern);
  }
  for (const marker of [":\\", "/Users/", "/home/", "\\Users\\"]) {
    assert.ok(!text.includes(marker), `README contains the absolute path marker ${marker}`);
  }
});

test("README documents redaction", () => {
  const text = readme();
  assert.ok(!text.includes("it does not exist yet"), "README still says --redact does not exist");
  assert.ok(!text.includes("Do not share the output yet"), "README still has the old warning block");
  const section = text.split(/^## Redaction$/m)[1]?.split(/^## /m)[0];
  assert.ok(section, "README needs a ## Redaction section");
  for (const pattern of [/SHA-256/, /\b12\b/, /command/i, /skill/i, /session id/i, /UUID/, /number/i, /timestamp/i, /model/i, /version/i, /guess/i, /skim|review|check/i]) {
    assert.match(section, pattern);
  }
  assert.match(text, /^session-xray --json --redact\b/m);
});

test("--help describes --redact", () => {
  const res = cli("--help");
  assert.equal(res.status, 0, res.stderr);
  // Commander wraps long descriptions.
  assert.match(res.stdout.replace(/\s+/g, " "), /--redact hash commands, skill and session names; drop paths and prompts, for sharing/);
});

test("README sample output comes from the fixtures", (t) => {
  const section = readme().split(/^## Sample output$/m)[1]?.split(/^## /m)[0];
  assert.ok(section, "README needs a ## Sample output section");
  assert.match(section.replace(/^```text\n[\s\S]*?^```$/gm, ""), /fixtures/i);
  const blocks = [...section.matchAll(/^```text\n([\s\S]*?)^```$/gm)].map((m) => m[1]!);
  assert.equal(blocks.length, 2, "Sample output holds exactly two text blocks");

  const { run } = sandbox(t);
  const check = (block: string, header: RegExp, ...args: string[]) => {
    const res = run(...args);
    assert.equal(res.status, 0, res.stderr);
    const real = new Set(res.stdout.split(/\r?\n/).map((line) => line.trimEnd()));
    assert.match(block, header);
    for (const line of block.split("\n").map((l) => l.trimEnd())) {
      if (line) assert.ok(real.has(line), `not a line of the CLI output: ${line}`);
    }
  };
  check(blocks[0]!, /^session-xray: 15 sessions,/m);
  check(blocks[1]!, /^session-08:/m, "show", "session-08");
});

test("fixtures print no version warning", (t) => {
  const { run } = sandbox(t);
  for (const args of [[], ["--json"], ["show", "session-15"]]) {
    const res = run(...args);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, "", args.join(" "));
  }
});

test("outside version warns on stderr", (t) => {
  const { dir, run } = sandbox(t);
  const record = {
    type: "attachment",
    version: "2.1.280",
    timestamp: "2026-11-01T00:00:00.000Z",
    sessionId: "session-old",
    attachment: { type: "hook_success", command: "echo a", hookEvent: "PreToolUse", hookName: "PreToolUse", content: "x" },
  };
  writeFileSync(join(dir, "config", "projects", "proj-beta", "session-old.jsonl"), `${JSON.stringify(record)}\n`);
  const warning = (counts: string) =>
    `warning: ${counts} sessions were written by Claude Code versions outside the tested range 2.1.286–2.1.332 (2.1.280); results may be incomplete.`;
  const ok = (...args: string[]) => {
    const res = run(...args);
    assert.equal(res.status, 0, res.stderr);
    return res;
  };

  const text = ok();
  assert.equal(text.stderr.trim(), warning("1 of 16"));
  assert.match(text.stdout, /^session-xray: 16 sessions,/m);
  assert.doesNotMatch(text.stdout, /warning:|tested range/);

  const asJson = ok("--json");
  assert.equal(asJson.stderr.trim(), warning("1 of 16"));
  const report = JSON.parse(asJson.stdout);
  assert.deepEqual(report.versions.tested, { min: "2.1.286", max: "2.1.332" });
  assert.equal(report.versions.seen["2.1.280"], 1);
  assert.equal(report.versions.outsideSessions, 1);

  const one = ok("show", "session-old");
  assert.equal(one.stderr.trim(), warning("1 of 1"));
  assert.match(one.stdout, /^session-old: 1 hook runs,/);
  assert.doesNotMatch(one.stdout, /warning:|tested range/);

  // Only the sessions that were looked at count.
  assert.equal(ok("show", "session-15").stderr, "");
  assert.equal(ok("--project", "alpha").stderr, "");
});

test("README documents the tested version range", () => {
  const text = readme();
  for (const needle of ["2.1.286", "2.1.332", "stderr"]) assert.ok(text.includes(needle), `README is missing ${needle}`);
});

type Run = (...args: string[]) => { status: number | null; stdout: string; stderr: string };

// session-05 cannot be read: the summary skips it, show fails, and neither names a path.
function assertUnreadable(run: Run, dir: string) {
  const noPaths = (text: string) => {
    for (const secret of [dir, "proj-", ".jsonl", "permission denied"]) assert.ok(!text.includes(secret), `leaked ${secret}`);
  };

  const all = run();
  assert.equal(all.status, 0, all.stderr);
  assert.match(all.stdout, /^session-xray: 14 sessions,/m);
  assert.match(all.stderr, /^warning: skipped session session-05: cannot read it \(EACCES\)\r?$/m);
  noPaths(all.stderr);

  const asJson = run("--json");
  assert.equal(asJson.status, 0, asJson.stderr);
  assert.equal(JSON.parse(asJson.stdout).sessions, 14); // the warning stays off stdout

  const one = run("show", "session-05");
  assert.notEqual(one.status, 0);
  assert.equal(one.stdout, "");
  assert.match(one.stderr, /^error: cannot read session session-05 \(EACCES\)\r?$/m);
  noPaths(one.stderr);
}

test("unreadable transcript is skipped with a warning", { skip: process.platform === "win32" }, (t) => {
  const { dir, run } = sandbox(t);
  const file = join(dir, "config", "projects", "proj-alpha", "session-05.jsonl");
  chmodSync(file, 0o000);
  t.after(() => existsSync(file) && chmodSync(file, 0o600)); // may run after the sandbox is removed
  assertUnreadable(run, dir);
});

test("a read error is reported without paths on every platform", (t) => {
  const { dir } = sandbox(t);
  const home = join(dir, "home");
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(dir, "config"), DENY_READ: "session-05.jsonl" };
  const preload = new URL("deny-read.mjs", import.meta.url).href;
  const run: Run = (...args) =>
    spawnSync(process.execPath, ["--import", "tsx", "--import", preload, "src/cli.ts", ...args], { cwd: root, encoding: "utf8", env });
  assertUnreadable(run, dir);
});

const SUB_CHARS = 1234;

// A synthetic subagent of session-11 (proj-beta), shaped like a real one, with its .meta.json.
function addSubagent(dir: string) {
  const subagents = join(dir, "config", "projects", "proj-beta", "session-11", "subagents");
  mkdirSync(subagents, { recursive: true });
  const record = {
    type: "attachment",
    isSidechain: true,
    agentId: "abc123",
    sessionId: "session-11",
    version: "2.1.317",
    timestamp: "2026-11-01T00:00:00.000Z",
    attachment: { type: "hook_success", command: "echo a", hookEvent: "SubagentStart", hookName: "SubagentStart", content: "x".repeat(SUB_CHARS) },
  };
  const file = join(subagents, "agent-abc123.jsonl");
  writeFileSync(file, `${JSON.stringify(record)}\n`);
  writeFileSync(join(subagents, "agent-abc123.meta.json"), JSON.stringify({ agentType: "fake-agent-type" }));
  return file;
}

// No agent id, subagent path or .meta.json content.
function assertNoAgent(text: string, dir: string) {
  assertNoPaths(text, dir);
  for (const secret of ["abc123", "subagents" + "/", "subagents" + "\\", "fake-agent-type", ".meta"]) assert.ok(!text.includes(secret), `leaked ${secret}`);
}

test("subagents are included", (t) => {
  const { dir, run } = sandbox(t);
  const before = json(run).report;
  // Older than the --since date below: the parent's mtime decides, not the subagent's.
  utimesSync(addSubagent(dir), new Date("2020-01-01"), new Date("2020-01-01"));

  const text = run();
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /^session-xray: 15 sessions \(\+1 subagent transcripts\), /);
  const { out, report } = json(run);
  assert.equal(report.sessions, 15);
  assert.equal(report.subagents, 1);
  assert.equal(report.totals.chars, before.totals.chars + SUB_CHARS);
  assert.equal(report.totals.runs, before.totals.runs + 1);
  assert.equal(report.cost.totalUSD, before.cost.totalUSD);
  for (const output of [text.stdout, text.stderr, out]) assertNoAgent(output, dir);

  assert.equal(json(run, "--project", "beta").report.subagents, 1);
  assert.equal(json(run, "--since", "2026-03-01").report.subagents, 1);
  const alpha = json(run, "--project", "alpha").report;
  assert.equal(alpha.subagents, 0);
  assert.equal(alpha.sessions, 8);
  assert.match(summary(run, 8, "--project", "alpha"), /^session-xray: 8 sessions, /);
});

test("an unreadable subagent is skipped and its parent kept", (t) => {
  const { dir, spawn } = sandbox(t);
  addSubagent(dir);
  const run = (...args: string[]) => spawn(args, { DENY_READ: "agent-abc123.jsonl" }, [new URL("deny-read.mjs", import.meta.url).href]);

  const res = run("--json");
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stderr, /^warning: skipped (session )?subagent of session-11: cannot read it \(EACCES\)\r?$/m);
  const report = JSON.parse(res.stdout);
  assert.equal(report.sessions, 15);
  assert.equal(report.subagents, 0);
  assert.equal(report.totals.chars, 427462);
  assertNoAgent(res.stderr + res.stdout, dir);

  // show still prints the parent, warns, and has no timeline for the skipped file.
  const shown = run("show", "session-11");
  assert.equal(shown.status, 0, shown.stderr);
  assert.match(shown.stdout, /^session-11: 30 hook runs,/);
  assert.match(shown.stderr, /^warning: skipped (session )?subagent of session-11: cannot read it \(EACCES\)\r?$/m);
  assert.doesNotMatch(shown.stdout, /session-11 subagent/);
  assertNoAgent(shown.stderr + shown.stdout, dir);
});

test("show prints subagent timelines", (t) => {
  const { dir, run } = sandbox(t);
  const show = (...args: string[]) => {
    const res = run("show", ...args);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, "", args.join(" "));
    return res.stdout;
  };
  const parent = show("session-11");
  const other = show("session-08");
  const first = addSubagent(dir);
  // A second one, to pin the order and the numbering.
  const attachment = { type: "hook_success", command: "echo b", hookEvent: "SubagentStart", hookName: "SubagentStart", content: "yy" };
  const second = { type: "attachment", agentId: "def456", sessionId: "session-11", version: "2.1.317", timestamp: "2026-11-01T00:00:01.000Z", attachment };
  writeFileSync(join(first, "..", "agent-def456.jsonl"), `${JSON.stringify(second)}\n`);

  const out = show("session-11");
  assert.match(out, /^session-11: 30 hook runs, 9 compactions, 10 skill listings\r?\n/);
  assert.match(out, /^session-11 subagent 1: 1 hook runs/m);
  const subagent = (i: number, line: string) => `session-11 subagent ${i}: 1 hook runs, 0 compactions, 0 skill listings\n${line}\n`;
  assert.equal(
    out,
    [
      parent,
      subagent(1, "2026-11-01 00:00:00  hook     SubagentStart  1,234 chars  echo a"),
      subagent(2, "2026-11-01 00:00:01  hook     SubagentStart  2 chars  echo b"),
    ].join("\n"),
  );
  assertNoAgent(out, dir);
  assert.ok(!out.includes("def456"), "leaked def456");

  assert.equal(show("session-08"), other);
});

test("show warns about a subagent's version", (t) => {
  const { dir, run } = sandbox(t);
  const file = addSubagent(dir);
  writeFileSync(file, readFileSync(file, "utf8").replace("2.1.317", "2.1.280"));
  const res = run("show", "session-11");
  assert.equal(res.status, 0, res.stderr);
  assert.equal(
    res.stderr.trim(),
    "warning: 1 of 1 sessions were written by Claude Code versions outside the tested range 2.1.286–2.1.332 (2.1.280); results may be incomplete.",
  );
  assert.doesNotMatch(res.stdout, /warning:|tested range/);
});

test("README documents subagents", () => {
  const paragraphs = readme().split("\n\n");
  assert.ok(
    paragraphs.some((p) => /subagent/.test(p) && /summary/i.test(p) && /\bshow\b/.test(p)),
    "README needs to say that subagent transcripts are included in the summary and in show",
  );
});

// Like `| head -c 0`: the read end of stdout is gone before the CLI writes.
function closedReader(dir: string, ...args: string[]) {
  const home = join(dir, "home");
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: join(dir, "config") };
  const child = spawnAsync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.destroy();
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
  return new Promise<{ status: number | null; stderr: string }>((done) => child.on("close", (status) => done({ status, stderr })));
}

test("a reader that closes early is a quiet normal exit", async (t) => {
  const { dir } = sandbox(t);
  for (const args of [["show", "session-11"], ["--redact", "show", "session-11"], ["--json"], ["--redact"]]) {
    assert.deepEqual(await closedReader(dir, ...args), { status: 0, stderr: "" }, args.join(" "));
  }
});

test("--redact hides asynchronous crashes", (t) => {
  const { spawn } = sandbox(t);
  for (const crash of ["throw new Error('CANARY')", "Promise.reject(new Error('CANARY'))"]) {
    // beforeExit: after the CLI has done its work and installed its handlers.
    const preload = `data:text/javascript,process.once('beforeExit', () => { ${crash} })`;
    const res = spawn(["--redact"], {}, [preload]);
    assert.equal(res.status, 1, crash);
    assert.equal(res.stderr.trim(), "error: unexpected failure", crash);
  }
});
