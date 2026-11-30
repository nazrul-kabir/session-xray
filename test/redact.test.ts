import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFile, type ParsedFile, type Rec } from "../src/parse/records.js";
import { HOOK_EVENTS, hash, redactEvent, redactModel, redactReport, redactSession, redactTimeline, redactTrigger } from "../src/redact.js";
import { buildReport, type Report } from "../src/report.js";
import { timeline, type TimelineEvent } from "../src/show.js";
import { fixtureSecrets, redactedLeaks } from "./leak.js";
import { sandbox } from "./sandbox.js";

// Independent of src, so a wrong hash() cannot agree with itself.
const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

const UUID = "01234567-89ab-cdef-0123-456789abcdef";

const names = Array.from({ length: 15 }, (_, i) => `session-${String(i + 1).padStart(2, "0")}`);
const fixture = (name: string) => parseFile(fileURLToPath(new URL(`fixtures/sessions/${name}.jsonl`, import.meta.url)));
const fixtures = () => Promise.all(names.map(fixture));

// Lenient Date.parse accepts this and reads it as a date earlier than every fixture.
const TS = "CANARY-TS 2026-01-01";

function canary(): ParsedFile {
  const base = { timestamp: TS, version: "2.1.300 CANARY-VERSION", sessionId: "CANARY-SESSION" };
  const run = (command: string, rest: { hookEvent?: string; hookName?: string }): Rec => ({
    ...base,
    kind: "hook_success",
    command,
    content: "CANARY-CONTENT",
    stderr: "CANARY-STDERR",
    ...rest,
  });
  const records: Rec[] = [
    run("CANARY-COMMAND", { hookEvent: "CANARY-EVENT", hookName: "CANARY-NAME" }),
    { ...base, kind: "compact_boundary", trigger: "CANARY-TRIGGER" },
    run("echo CANARY-START", { hookEvent: "SessionStart", hookName: "SessionStart:CANARY" }),
    { ...base, kind: "hook_additional_context", content: ["CANARY-EXTRA"], hookName: "CANARY-CONTEXT", hookEvent: "CANARY-EVENT" },
    { ...base, kind: "stop_hook_summary", hookCount: 1, commands: ["CANARY-STOP"], hookErrors: ["CANARY-ERROR"], preventedContinuation: false },
    { ...base, kind: "compact_summary", text: "CANARY-SUMMARY" },
    { ...base, kind: "skill_listing", content: "CANARY-LISTING", names: ["CANARY-LISTED"], digests: ["CANARY-DIGEST"] },
    { ...base, kind: "invoked_skills", skills: [{ name: "CANARY-SKILL", path: "CANARY-PATH", content: "CANARY-BODY" }] },
    { ...base, kind: "assistant", messageId: "CANARY-MESSAGE", model: "CANARY-MODEL" },
    { ...base, kind: "cost_state", totalCostUSD: 1, modelCosts: { "CANARY-MODEL": 0.5, "claude-CANARY": 0.5 } },
  ];
  const unknown = { "fake-type": { "CANARY-UNKNOWN-VERSION": 1 } };
  return { file: join("fake", "CANARY-SESSION.jsonl"), records, lines: records.length, bad: 0, duplicates: 0, unknown };
}

const hasCanary = (value: unknown) => /canary/i.test(JSON.stringify(value));

// A count only, so a failure never echoes transcript text.
function secretsIn(value: unknown): number {
  const text = JSON.stringify(value);
  return fixtureSecrets().filter((s) => text.includes(JSON.stringify(s).slice(1, -1))).length;
}

test("redactedLeaks rejects free text that only looks allowlisted", () => {
  const good = [
    sha("x"),
    UUID,
    "SessionStart",
    "SessionStart:compact",
    "claude-fake-1",
    "<synthetic>",
    "2.1.300",
    "2026-01-01T00:00:00.000Z",
    "hook_success",
    "additional_context",
    "unknown",
    "manual",
    "chars/4, ±25%",
  ];
  assert.deepEqual(redactedLeaks({ good, modelCosts: { "claude-fake-1": 1 }, seen: { "2.1.300": 1 }, type: "hook" }), []);
  const bad = [
    "CANARY",
    "MadeUpEvent",
    "SessionStart:CANARY",
    "SessionStart:compact CANARY",
    "claude-CANARY",
    "2.1.300 CANARY",
    "2.1.300-CANARY",
    `${UUID}-CANARY`,
    "session-08",
    TS,
    "2026-01-01",
    "2026-01-01T00:00:00+02:00",
    "hook",
    `${sha("x")}0`,
  ];
  bad.forEach((s, i) => assert.equal(redactedLeaks([s]).length, 1, `bad case ${i} was not caught`));
  for (const value of [{ modelCosts: { CANARY: 1 } }, { versions: { seen: { "2.1.300 CANARY": 1 } } }]) {
    const problems = redactedLeaks(value);
    assert.equal(problems.length, 1);
    assert.ok(!hasCanary(problems), "a problem echoes the text");
  }
});

test("HOOK_EVENTS holds the Claude Code hook events", () => {
  assert.equal(HOOK_EVENTS.size, 30);
  for (const event of ["SessionStart", "PreToolUse", "SubagentStart", "Stop", "MessageDisplay"]) assert.ok(HOOK_EVENTS.has(event), event);
});

test("hash is 12 hex and stable", () => {
  for (const text of ["", "echo a", "fake-skill", "±"]) {
    assert.match(hash(text), /^[0-9a-f]{12}$/);
    assert.equal(hash(text), sha(text));
    assert.equal(hash(text), hash(text));
  }
  assert.notEqual(hash("echo a"), hash("echo b"));
});

test("redactSession keeps UUIDs and hashes the rest", () => {
  for (const id of [UUID, UUID.toUpperCase()]) assert.equal(redactSession(id), id);
  for (const id of [
    "session-08",
    "CANARY-SESSION",
    "",
    `${UUID}-CANARY`,
    `CANARY-${UUID}`,
    `${UUID}\n`,
    UUID.replaceAll("-", ""),
    UUID.replace("0", "g"),
    `agent-${UUID}`,
  ]) {
    assert.equal(redactSession(id), sha(id), JSON.stringify(id));
  }
});

test("redactEvent keeps known events and suffixes", () => {
  for (const name of ["SessionStart", "PreToolUse", "SessionStart:startup", "SessionStart:resume", "SessionStart:compact", "SessionStart:clear"]) {
    assert.equal(redactEvent(name), name);
  }
  for (const name of [
    "CANARY-EVENT",
    "MadeUpEvent",
    "SessionStart:CANARY",
    "CANARY:startup",
    "SessionStart:",
    "SessionStart:compact:CANARY",
    "SessionStart:compact CANARY",
    "SessionStart CANARY",
    "SessionStart\n",
    "sessionstart",
    "PreToolUse:Bash",
    "constructor",
    "__proto__",
    "",
  ]) {
    assert.equal(redactEvent(name), sha(name), JSON.stringify(name));
  }
});

test("redactModel keeps model ids and hashes the rest", () => {
  for (const model of ["claude-fake-1", "claude-fake-1.5-20260101", "<synthetic>"]) assert.equal(redactModel(model), model);
  for (const model of ["CANARY-MODEL", "claude-", "claude-CANARY", "claude-fake canary", "claude-fake/canary", "claude-fake\n", "my-claude-fake", "<synthetic> x", "gpt-fake"]) {
    assert.equal(redactModel(model), sha(model), JSON.stringify(model));
  }
});

test("redactTrigger keeps auto and manual and hashes the rest", () => {
  for (const trigger of ["auto", "manual"]) assert.equal(redactTrigger(trigger), trigger);
  for (const trigger of ["CANARY", "automatic", "auto CANARY", "Auto", "manual\n", ""]) {
    assert.equal(redactTrigger(trigger), sha(trigger), JSON.stringify(trigger));
  }
});

// Every field redactReport rewrites, with kept and hashed values where the field has an allowlist.
test("redactReport rewrites exactly the transcript strings and does not change its input", () => {
  const row = { runs: 2, chars: 8, estTokens: 2, sessions: 1 };
  const causes = { startup: 1, resume: 0, compact: 0, clear: 0, unknown: 1 };
  const input: Report = {
    sessions: 2,
    window: { from: "2026-01-01T00:00:00.000Z", to: "2026-01-02T00:00:00.000Z" },
    tokenEstimate: "chars/4, ±25%",
    totals: { runs: 4, chars: 16, estTokens: 4 },
    hooks: [
      // A command is hashed even when it spells an allowlisted value.
      { source: "hook_success", key: "SessionStart", events: ["SessionStart", "MadeUpEvent"], ...row },
      { source: "additional_context", key: "SessionStart:compact", events: [], ...row },
      { source: "additional_context", key: "SessionStart:CANARY", events: ["Stop"], ...row },
    ],
    stopHooks: { summaries: 1, runs: 2, errors: 0, blocked: 0, commands: [{ command: UUID, runs: 2 }] },
    refires: [
      {
        session: UUID,
        runs: 4,
        compactions: 3,
        causes,
        events: [
          { cause: "startup", boundary: null },
          { cause: "unknown", boundary: { index: 1, trigger: "auto" } },
          { cause: "unknown", boundary: { index: 2, trigger: "CANARY" } },
          { cause: "unknown", boundary: { index: 3 } },
        ],
      },
      { session: "session-08", runs: 0, compactions: 0, causes, events: [] },
    ],
    cost: {
      totalUSD: 3,
      sessionsWithCost: 2,
      sessions: [
        { session: "CANARY-SESSION", totalCostUSD: 2, modelCosts: { "claude-fake-1": 1, "CANARY-MODEL": 1 } },
        { session: UUID, totalCostUSD: 1, modelCosts: { "<synthetic>": 1 } },
      ],
    },
    skills: {
      listings: { count: 1, chars: 4, estTokens: 1, resends: 0, resendChars: 0 },
      invoked: [{ name: "claude-fake-1", ...row }],
    },
    versions: {
      tested: { min: "2.1.286", max: "2.1.332" },
      seen: { "2.1.300": 2, "CANARY-V": 1, "2.1.300 CANARY": 1 },
      outsideSessions: 1,
    },
    subagents: 2,
  } as Report;
  const before = structuredClone(input);
  const output = redactReport(input);
  assert.deepEqual(input, before, "input was changed");
  assert.notEqual(output, input);

  const expected = structuredClone(before);
  expected.hooks[0]!.key = sha("SessionStart");
  expected.hooks[0]!.events = ["SessionStart", sha("MadeUpEvent")];
  expected.hooks[2]!.key = sha("SessionStart:CANARY");
  expected.stopHooks.commands[0]!.command = sha(UUID);
  expected.refires[0]!.events[2]!.boundary!.trigger = sha("CANARY");
  expected.refires[1]!.session = sha("session-08");
  expected.cost.sessions[0]!.session = sha("CANARY-SESSION");
  expected.cost.sessions[0]!.modelCosts = { "claude-fake-1": 1, [sha("CANARY-MODEL")]: 1 };
  expected.skills.invoked[0]!.name = sha("claude-fake-1");
  expected.versions.seen = { "2.1.300": 2, [sha("CANARY-V")]: 1, [sha("2.1.300 CANARY")]: 1 };
  // JSON round trip: an absent and an undefined trigger are the same.
  assert.deepEqual(JSON.parse(JSON.stringify(output)), expected);
});

test("redactReport on a canary file", async () => {
  const report = buildReport([...(await fixtures()), canary()]);
  assert.ok(hasCanary(report), "canaries are not wired");
  const redacted = redactReport(report);
  assert.ok(!hasCanary(redacted), "a canary survived redaction");
  assert.deepEqual(redactedLeaks(redacted), []);
});

test("redactReport on fixtures keeps numbers and drops fixture text", async () => {
  const report = buildReport(await fixtures());
  const before = structuredClone(report);
  assert.ok(secretsIn(report) > 0, "fixtureSecrets is not wired");
  const redacted = redactReport(report);
  assert.deepEqual(report, before, "input was changed");
  assert.equal(secretsIn(redacted), 0);
  assert.deepEqual(redactedLeaks(redacted), []);
  for (const key of ["sessions", "window", "tokenEstimate", "totals"] as const) assert.deepEqual(redacted[key], report[key], key);
  const numbers = (r: Report) => ({
    hooks: r.hooks.map(({ source, runs, chars, estTokens, sessions }) => ({ source, runs, chars, estTokens, sessions })),
    stop: [r.stopHooks.summaries, r.stopHooks.runs, r.stopHooks.errors, r.stopHooks.blocked, r.stopHooks.commands.map((c) => c.runs)],
    refires: r.refires.map(({ runs, compactions, causes }) => ({ runs, compactions, causes })),
    cost: [r.cost.totalUSD, r.cost.sessionsWithCost, r.cost.sessions.map((s) => [s.totalCostUSD, Object.values(s.modelCosts)])],
    skills: [r.skills.listings, r.skills.invoked.map(({ runs, chars, estTokens, sessions }) => ({ runs, chars, estTokens, sessions }))],
  });
  assert.deepEqual(numbers(redacted), numbers(report));
});

test("redactTimeline rewrites keys, names, events and triggers", () => {
  const timestamp = "2026-01-01T00:00:00.000Z";
  const input: TimelineEvent[] = [
    { type: "hook", timestamp, source: "hook_success", key: "SessionStart", event: "SessionStart", name: "SessionStart:startup", chars: 1 },
    { type: "hook", timestamp, source: "hook_success", key: "echo a", event: "MadeUpEvent", name: "SessionStart:CANARY", chars: 2 },
    { type: "hook", source: "additional_context", key: "PostToolUse", event: "PostToolUse", chars: 3 },
    { type: "hook", source: "additional_context", key: "CANARY-CONTEXT", name: "CANARY-CONTEXT", chars: 4 },
    { type: "compaction", timestamp, index: 1, trigger: "manual", preTokens: 100, postTokens: 10 },
    { type: "compaction", index: 2, trigger: "CANARY" },
    { type: "compaction", index: 3 },
    { type: "skill_listing", timestamp, chars: 5, skillCount: 2, isInitial: true },
  ];
  const before = structuredClone(input);
  const output = redactTimeline(input);
  assert.deepEqual(input, before, "input was changed");

  const expected = structuredClone(before) as unknown as Record<string, unknown>[];
  Object.assign(expected[0]!, { key: sha("SessionStart") });
  Object.assign(expected[1]!, { key: sha("echo a"), event: sha("MadeUpEvent"), name: sha("SessionStart:CANARY") });
  Object.assign(expected[3]!, { key: sha("CANARY-CONTEXT"), name: sha("CANARY-CONTEXT") });
  Object.assign(expected[5]!, { trigger: sha("CANARY") });
  assert.deepEqual(JSON.parse(JSON.stringify(output)), expected);
});

test("redactTimeline lets no raw timestamp text through", () => {
  const listing = (timestamp: string): TimelineEvent => ({ type: "skill_listing", timestamp, chars: 1 });
  const output = redactTimeline([listing(TS), listing("CANARY not a date"), listing("2026-01-01T00:00:00+02:00")]);
  assert.equal(output.length, 3);
  assert.ok(!hasCanary(output), "a canary survived redaction");
  assert.deepEqual(redactedLeaks(output), []);
  assert.equal(output[2]!.timestamp, "2025-12-31T22:00:00.000Z");
});

test("redactTimeline on session-08 and the canary", async () => {
  const raw = [...timeline(await fixture("session-08")), ...timeline(canary())];
  assert.ok(hasCanary(raw) && secretsIn(raw) > 0, "canaries are not wired");
  const redacted = redactTimeline(raw);
  assert.equal(redacted.length, raw.length);
  assert.ok(!hasCanary(redacted), "a canary survived redaction");
  assert.equal(secretsIn(redacted), 0);
  assert.deepEqual(redactedLeaks(redacted), []);
});

// End to end: nothing from a transcript, the file system or the command line may come out of the CLI under --redact.
const canaryId = "0c0c0c0c-1111-2222-3333-444444444444";
const winPath = "C:\\Users\\canary\\x";
const nixPath = "/home/canary/x";

// Raw transcript lines with a marker in every field the tool reads.
function canaryLines(tag: string): string {
  const base = { timestamp: "CANARY-TS 2026-01-01", version: "CANARY-VERSION", sessionId: `CANARY-${tag}`, cwd: winPath };
  const attachment = (a: object) => ({ ...base, type: "attachment", attachment: a });
  const hook = (command: string, hookEvent: string, hookName: string) =>
    attachment({ type: "hook_success", command, hookEvent, hookName, content: "CANARY-CONTENT", stdout: "CANARY-STDOUT", stderr: "CANARY-STDERR" });
  return [
    hook(`CANARY-COMMAND ${winPath} ${nixPath}`, "CANARY-EVENT", "CANARY-NAME"),
    { ...base, type: "system", subtype: "compact_boundary", compactMetadata: { trigger: "CANARY-TRIGGER", preTokens: 10, postTokens: 1 } },
    hook(`echo CANARY-START ${nixPath}`, "SessionStart", "SessionStart:CANARY"),
    attachment({ type: "hook_additional_context", content: ["CANARY-EXTRA"], hookName: "CANARY-CONTEXT", hookEvent: "CANARY-EVENT" }),
    { ...base, type: "system", subtype: "stop_hook_summary", hookCount: 1, hookInfos: [{ command: `CANARY-STOP ${winPath}` }], hookErrors: ["CANARY-ERROR"] },
    { ...base, type: "user", message: { role: "user", content: `CANARY-PROMPT ${nixPath}` } },
    { ...base, type: "user", isCompactSummary: true, message: { role: "user", content: "CANARY-SUMMARY" } },
    attachment({ type: "skill_listing", content: "CANARY-LISTING", names: ["CANARY-LISTED"], digests: ["CANARY-DIGEST"], skillCount: 1, isInitial: true }),
    attachment({ type: "invoked_skills", skills: [{ name: "CANARY-SKILL", path: winPath, content: "CANARY-BODY" }] }),
    { ...base, type: "assistant", requestId: "CANARY-REQUEST", message: { id: `CANARY-MESSAGE-${tag}`, model: "CANARY-MODEL" } },
    { ...base, type: "cost-state", totalCostUSD: 1, modelUsage: { "CANARY-MODEL": { costUSD: 0.5 }, "claude-CANARY": { costUSD: 0.5 } } },
    { ...base, type: "CANARY-TYPE", subtype: "CANARY-SUBTYPE" },
    // Versions are transcript text too: free text on known and unknown records, and one real version outside the tested range.
    { ...base, version: "CANARY-UNKNOWN-VERSION", type: "CANARY-TYPE" },
    { ...base, version: "2.1.280 CANARY-VERSION-SUFFIX", type: "assistant", message: { id: `CANARY-SUFFIX-${tag}` } },
    { ...base, version: "2.1.280", type: "CANARY-TYPE" },
  ]
    .map((line) => `${JSON.stringify(line)}\n`)
    .join("");
}

const INSIDE_BYTES = 4321;

// Two capped hooks for CANARY-A: one output file inside its session dir, one that escapes it.
function addCappedHooks(project: string) {
  const results = join(project, "CANARY-A", "tool-results");
  mkdirSync(results, { recursive: true });
  const inside = join(results, "CANARY-OUTPUT.txt");
  writeFileSync(inside, "CANARY-FILE".padEnd(INSIDE_BYTES, "x"));
  writeFileSync(join(project, "..", "CANARY-OUTSIDE.txt"), "CANARY-OUTSIDE".padEnd(999, "x"));
  for (const persistedOutputPath of [inside, "../../CANARY-OUTSIDE.txt"]) {
    const attachment = { type: "hook_success", command: "CANARY-CAPPED", hookEvent: "Stop", content: "CANARY-PREVIEW", persistedOutputPath };
    appendFileSync(join(project, "CANARY-A.jsonl"), `${JSON.stringify({ type: "attachment", version: "CANARY-VERSION", attachment })}\n`);
  }
}

const subCommand = "CANARY-SUB-COMMAND";

// A subagent of CANARY-A, with a marker in its file name, its records and its .meta.json.
function addSubagent(project: string) {
  const subagents = join(project, "CANARY-A", "subagents");
  mkdirSync(subagents, { recursive: true });
  const record = {
    type: "attachment",
    isSidechain: true,
    agentId: "CANARY",
    sessionId: "CANARY-A",
    version: "CANARY-VERSION",
    timestamp: "CANARY-TS 2026-01-01",
    attachment: { type: "hook_success", command: subCommand, hookEvent: "SubagentStart", hookName: "SubagentStart:CANARY", content: "CANARY-SUB-CONTENT" },
  };
  writeFileSync(join(subagents, "agent-CANARY.jsonl"), `${JSON.stringify(record)}\n`);
  writeFileSync(join(subagents, "agent-CANARY.meta.json"), JSON.stringify({ agentType: "CANARY-AGENT-TYPE", description: "CANARY-DESCRIPTION" }));
}

// The 15 fixtures plus CANARY-A (with a subagent), CANARY-B and one UUID-named canary transcript.
function canarySandbox(t: TestContext) {
  const box = sandbox(t);
  const project = join(box.dir, "config", "projects", "proj-canary");
  mkdirSync(project, { recursive: true });
  const add = (name: string, tag: string) => writeFileSync(join(project, `${name}.jsonl`), canaryLines(tag));
  add("CANARY-A", "A");
  add("CANARY-B", "B");
  add(canaryId, "U");
  addCappedHooks(project);
  addSubagent(project);
  return { ...box, add };
}

const denyRead = new URL("deny-read.mjs", import.meta.url).href;

type Result = { status: number | null; stdout: string; stderr: string };

// No output of a --redact run may hold these. Failures name the rule, never the text.
function assertClean(res: Result, dir: string, label: string) {
  const secrets = fixtureSecrets();
  for (const [stream, text] of [["stdout", res.stdout], ["stderr", res.stderr]] as const) {
    const where = `${label}: ${stream}`;
    assert.ok(!/canary/i.test(text), `${where} holds a canary`);
    for (const word of [dir, JSON.stringify(dir).slice(1, -1), "proj-", ".jsonl", "Users", "tool-results"]) assert.ok(!text.includes(word), `${where} holds a path part`);
    const found = secrets.filter((s) => text.includes(s) || text.includes(JSON.stringify(s).slice(1, -1))).length;
    assert.equal(found, 0, `${where} holds fixture text`);
  }
}

// A successful run: clean, and JSON output passes the allowlist walker.
function assertRedacted(res: Result, dir: string, args: string[]) {
  const label = args.join(" ");
  assertClean(res, dir, label);
  assert.equal(res.status, 0, `${label}: failed`);
  if (!args.includes("--json") || args.includes("show")) return;
  const report = JSON.parse(res.stdout);
  assert.equal(report.redacted, true, label);
  assert.deepEqual(redactedLeaks(report), [], label);
}

const canaryVersions = ["2.1.280 CANARY-VERSION-SUFFIX", "CANARY-UNKNOWN-VERSION", "CANARY-VERSION"];

// The version warning is there, with the free-text versions hashed.
function assertVersionWarning(stderr: string, counts: string, label: string) {
  const list = ["2.1.280", ...canaryVersions.map(sha)].join(", ");
  const line = `warning: ${counts} sessions were written by Claude Code versions outside the tested range 2.1.286–2.1.332 (${list}); results may be incomplete.`;
  assert.ok(stderr.split(/\r?\n/).includes(line), `${label}: no redacted version warning`);
}

function assertRejected(res: Result, dir: string, label: string) {
  assertClean(res, dir, label);
  assert.notEqual(res.status, 0, `${label}: did not fail`);
  assert.equal(res.stdout, "", label);
  assert.match(res.stderr, /^error: /, label);
}

test("leak test: summary and --json under --redact", (t) => {
  const { dir, run } = canarySandbox(t);
  for (const args of [
    ["--redact"],
    ["--redact", "--json"],
    ["--json", "--redact"],
    ["--json", "--redact", "--project", "canary"],
    ["--project", "canary", "--redact"],
    ["--redact", "--since", "2025-01-01"],
    ["--since=2025-01-01", "--json", "--redact"],
    ["--redact", "--redact"],
  ]) {
    const res = run(...args);
    assertRedacted(res, dir, args);
    // Not vacuous: the canary rows are there, hashed.
    assert.ok(res.stdout.includes(sha("CANARY-SKILL")), `${args.join(" ")}: no hashed skill name`);
    assertVersionWarning(res.stderr, args.includes("--project") ? "3 of 3" : "3 of 18", args.join(" "));
    if (!args.includes("--json")) continue;
    const { versions, subagents, hooks } = JSON.parse(res.stdout);
    assert.equal(subagents, 1, `${args.join(" ")}: subagent not counted`);
    assert.ok(hooks.some((row: { key: string }) => row.key === sha(subCommand)), `${args.join(" ")}: no hashed subagent command`);
    for (const v of ["2.1.280", ...canaryVersions.map(sha)]) assert.equal(versions.seen[v], 3, `${args.join(" ")}: versions.seen`);
    assert.equal(versions.outsideSessions, 3);
  }
  for (const args of [["--redact", "--project", "CANARY-NOTHING"], ["--redact", "--json", "--project", "CANARY-NOTHING"]]) {
    assertRedacted(run(...args), dir, args);
  }
});

test("leak test: show under --redact", (t) => {
  const { dir, run } = canarySandbox(t);
  const show = (args: string[], label: string) => {
    const res = run(...args);
    assertRedacted(res, dir, args);
    assert.ok(res.stdout.startsWith(`${label}: `), `${args.join(" ")}: wrong header label`);
    return res;
  };
  assertVersionWarning(show(["show", "CANARY-A", "--redact"], sha("CANARY-A")).stderr, "1 of 1", "show CANARY-A");
  show(["--redact", "show", "CANARY-A"], sha("CANARY-A"));
  show(["show", "--redact", "CANARY-A"], sha("CANARY-A"));
  show(["--json", "show", "CANARY-B", "--redact"], sha("CANARY-B"));
  show(["--since", "CANARY-DATE", "--project", "CANARY", "show", "CANARY-A", "--redact"], sha("CANARY-A"));
  show(["show", canaryId.slice(0, 8), "--redact"], canaryId);
  for (const name of names) show(["show", name, "--redact"], sha(name));
  // The subagent timeline is there, hashed: no agent id or file name (assertClean covers the canaries).
  for (const args of [["show", "CANARY-A", "--redact"], ["--redact", "show", "CANARY-A"]]) {
    const { stdout, stderr } = show(args, sha("CANARY-A"));
    const label = args.join(" ");
    const lines = stdout.split(/\r?\n/);
    const start = lines.indexOf(`${sha("CANARY-A")} subagent 1: 1 hook runs, 0 compactions, 0 skill listings`);
    assert.ok(start > 0, `${label}: no subagent timeline`);
    assert.equal(lines[start - 1], "", `${label}: no blank line before the subagent`);
    assert.ok(lines[start + 1]!.includes(sha(subCommand)), `${label}: no hashed subagent command`);
    assert.ok(lines[start + 1]!.includes(sha("SubagentStart:CANARY")), `${label}: no hashed subagent hook name`);
    assert.ok(!/agent-/i.test(stdout + stderr), `${label}: agent file name`);
  }
});

test("leak test: the tool's own errors under --redact", (t) => {
  const { dir, run } = canarySandbox(t);
  const noMatch = "error: no session matches the given id";
  const ambiguous = "error: ambiguous session id: 2 sessions match";
  const badDate = "error: invalid --since date";
  const cases: [string[], string][] = [
    [["show", "CANARY", "--redact"], ambiguous],
    [["--redact", "show", "CANARY"], ambiguous],
    [["show", "nope-CANARY", "--redact"], noMatch],
    [["--redact", "show", "nope-CANARY"], noMatch],
    [["show", winPath, "--redact"], noMatch],
    [["--redact", "show", "--", "--CANARY"], noMatch],
    [["--since", "CANARY-DATE", "--redact"], badDate],
    [["--redact", "--since", "CANARY-DATE"], badDate],
    [["--redact", "--json", `--since=${nixPath}`], badDate],
  ];
  for (const [args, message] of cases) {
    const res = run(...args);
    assertRejected(res, dir, args.join(" "));
    assert.equal(res.stderr.trim(), message, args.join(" "));
  }
});

// Commander writes these itself, and by default echoes what was typed.
test("leak test: usage errors under --redact", (t) => {
  const { dir, run } = canarySandbox(t);
  for (const args of [
    ["--redact", "--CANARY"],
    ["--CANARY", "--redact"],
    ["--redact", `--CANARY=${nixPath}`],
    ["-CANARY", "--redact"],
    ["--redact=CANARY"],
    ["--redact", "--json=CANARY"],
    ["--json=CANARY", "--redact"],
    ["show", "--CANARY", "--redact"],
    ["show", "--CANARY", "CANARY-A", "--redact"],
    ["--redact", "show", "CANARY-A", "--CANARY"],
    ["--CANARY", "show", "CANARY-A", "--redact"],
    ["--redact", "CANARY"],
    ["CANARY", "--redact"],
    ["--redact", "shwo", "CANARY-A"],
    ["--redact", "--", "--CANARY"],
    ["show", "CANARY-A", winPath, "--redact"],
    ["--redact", "show", "CANARY-A", "CANARY-B"],
    ["--redact", "show"],
    ["show", "--redact"],
    ["--redact", "--since"],
    ["--redact", "--project"],
  ]) {
    assertRejected(run(...args), dir, args.join(" "));
  }
  // help is not necessarily an error, but it must not echo either.
  for (const args of [["help", "CANARY", "--redact"], ["--redact", "help", "CANARY"], ["--redact", "--help", "CANARY"]]) {
    assertClean(run(...args), dir, args.join(" "));
  }
});

// deny-read.mjs makes the open fail on every platform; chmod 000 does nothing on Windows.
test("leak test: unreadable transcript under --redact", (t) => {
  const { dir, spawn, add } = canarySandbox(t);
  add("CANARY-DENIED", "D");
  const run = (...args: string[]) => spawn(args, { DENY_READ: "CANARY-DENIED.jsonl" }, [denyRead]);
  const warning = new RegExp(`^warning: skipped session ${sha("CANARY-DENIED")}: cannot read it \\(EACCES\\)\\r?$`, "m");
  for (const args of [["--redact"], ["--redact", "--json"]]) {
    const res = run(...args);
    assertRedacted(res, dir, args);
    assert.match(res.stderr, warning, args.join(" "));
  }
  for (const args of [["show", "CANARY-DENIED", "--redact"], ["--redact", "show", "CANARY-DENIED"]]) {
    const res = run(...args);
    assertRejected(res, dir, args.join(" "));
    assert.equal(res.stderr.trim(), "error: cannot read session (EACCES)", args.join(" "));
  }
});

test("leak test: unreadable subagent under --redact", (t) => {
  const { dir, spawn } = canarySandbox(t);
  const warning = new RegExp(`^warning: skipped (session )?subagent of ${sha("CANARY-A")}: cannot read it \\(EACCES\\)\\r?$`, "m");
  for (const args of [["--redact"], ["--redact", "--json"]]) {
    const res = spawn(args, { DENY_READ: "agent-CANARY.jsonl" }, [denyRead]);
    assertRedacted(res, dir, args);
    assert.match(res.stderr, warning, args.join(" "));
  }
  const shown = spawn(["show", "CANARY-A", "--redact"], { DENY_READ: "agent-CANARY.jsonl" }, [denyRead]);
  assertRedacted(shown, dir, ["show", "CANARY-A", "--redact"]);
  assert.match(shown.stderr, warning, "show");
});

// The control for the leak tests: the same sandbox does show the canaries without the flag.
test("canaries appear without --redact", (t) => {
  const { run, spawn, add } = canarySandbox(t);
  const reaches = (args: string[], ...needles: string[]) => {
    const res = run(...args);
    for (const needle of needles) assert.ok((res.stdout + res.stderr).includes(needle), `${args.join(" ")}: ${needle} is not wired`);
  };
  reaches([], "CANARY-COMMAND", "CANARY-SKILL", "CANARY-EVENT");
  reaches(["--json"], "CANARY-COMMAND", "CANARY-SKILL", "CANARY-STOP", "CANARY-MODEL", "CANARY-CONTEXT", "CANARY-TRIGGER", "CANARY-A");
  reaches(["show", "CANARY-A"], "CANARY-A:", "CANARY-COMMAND", "CANARY-NAME", "CANARY-TRIGGER");
  // Subagent records are read.
  reaches(["--json"], subCommand);
  reaches(["show", "CANARY-A"], "CANARY-A subagent 1:", subCommand, "SubagentStart:CANARY");
  // Version text reaches the warning and the histogram.
  reaches([], "2.1.280", ...canaryVersions);
  reaches(["--json"], ...canaryVersions);
  reaches(["show", "CANARY-A"], ...canaryVersions);
  // Messages without the flag stay as they were.
  reaches(["show", "CANARY"], "error: ambiguous session id CANARY: 2 sessions match");
  reaches(["show", "nope-CANARY"], "error: no session matches nope-CANARY");
  reaches(["--since", "CANARY-DATE"], "error: invalid --since date: CANARY-DATE");
  reaches(["--CANARY"], "unknown option '--CANARY'");
  reaches(["show", "CANARY-A", "--CANARY"], "unknown option '--CANARY'");

  add("CANARY-DENIED", "D");
  const denied = spawn([], { DENY_READ: "CANARY-DENIED.jsonl" }, [denyRead]);
  assert.match(denied.stderr, /^warning: skipped session CANARY-DENIED: cannot read it \(EACCES\)\r?$/m);
});

test("--redact --json keeps the numbers", (t) => {
  const { run } = canarySandbox(t);
  const json = (...args: string[]) => {
    const res = run("--json", ...args);
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };
  const plain = json();
  const redacted = json("--redact");
  assert.deepEqual(Object.keys(redacted), Object.keys(plain));
  assert.deepEqual(Object.keys(redacted).slice(0, 2), ["schemaVersion", "redacted"]);
  assert.equal(plain.redacted, false);
  assert.equal(redacted.redacted, true);
  assert.deepEqual(redacted.totals, plain.totals);
  assert.equal(redacted.sessions, plain.sessions);
  assert.equal(redacted.cost.totalUSD, plain.cost.totalUSD);
  assert.deepEqual(redacted.skills.listings, plain.skills.listings);
});

// The output path is a canary too: assertClean covers it in every --redact run above.
test("capped output is sized only inside the session dir and its path is never printed", (t) => {
  const { dir, run } = canarySandbox(t);
  const bytes = INSIDE_BYTES.toLocaleString("en-US");
  const line = "Capped hook output: 2 runs hit the 10,000-char cap; " + bytes + " bytes in referenced files (chars count only what reached context)";
  const escapedDir = JSON.stringify(dir).slice(1, -1);
  const words = ["tool-results", "CANARY-OUTPUT", "CANARY-OUTSIDE", "CANARY-FILE", "outputPath", dir, escapedDir];
  for (const flags of [[], ["--redact"]]) {
    const label = flags.join(" ") || "no flags";
    const text = run(...flags);
    assert.equal(text.status, 0, label);
    assert.ok(text.stdout.split(/\r?\n/).includes(line), label + ": no capped line");
    const json = run(...flags, "--json");
    const rows: { capped: number; cappedBytes: number }[] = JSON.parse(json.stdout).hooks;
    assert.equal(rows.reduce((sum, row) => sum + row.capped, 0), 2, label);
    assert.equal(rows.reduce((sum, row) => sum + row.cappedBytes, 0), INSIDE_BYTES, label);
    // With or without --redact, neither the path nor the file content comes out.
    const shown = run(...flags, "show", "CANARY-A");
    assert.equal(shown.status, 0, label);
    for (const res of [text, json, shown]) {
      const out = res.stdout + res.stderr;
      words.forEach((word, i) => assert.ok(!out.includes(word), label + ": output holds forbidden word " + i));
    }
  }
});
