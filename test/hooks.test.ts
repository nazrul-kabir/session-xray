import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { aggregateHooks, refires, stopHooks } from "../src/hooks.js";
import { parseFile, type ParsedFile, type Rec } from "../src/parse/records.js";

const parsed = (records: Rec[], name = "s1"): ParsedFile => ({
  file: join("fake", `${name}.jsonl`),
  records,
  lines: records.length,
  bad: 0,
  duplicates: 0,
  unknown: {},
});

const success = (command: string, content: string, rest: { hookEvent?: string; hookName?: string; stderr?: string } = {}): Rec => ({
  kind: "hook_success",
  command,
  content,
  stderr: "",
  ...rest,
});

const context = (content: string[], rest: { hookEvent?: string; hookName?: string } = {}): Rec => ({
  kind: "hook_additional_context",
  content,
  ...rest,
});

const fixtures = () =>
  Promise.all(
    Array.from({ length: 15 }, (_, i) =>
      parseFile(fileURLToPath(new URL(`fixtures/sessions/session-${String(i + 1).padStart(2, "0")}.jsonl`, import.meta.url))),
    ),
  );

test("aggregateHooks sums runs and chars per command", () => {
  const rows = aggregateHooks([
    parsed([success("echo a", "1234"), success("echo b", "123456"), success("echo a", "123")], "s1"),
    parsed([success("echo a", "123")], "s2"),
  ]);
  assert.deepEqual(rows, [
    { source: "hook_success", key: "echo a", events: [], runs: 3, chars: 10, estTokens: 3, sessions: 2, capped: 0, cappedBytes: 0 },
    { source: "hook_success", key: "echo b", events: [], runs: 1, chars: 6, estTokens: 2, sessions: 1, capped: 0, cappedBytes: 0 },
  ]);
});

test("aggregateHooks lists distinct events sorted", () => {
  const [row] = aggregateHooks([
    parsed([
      success("echo a", "x", { hookEvent: "Stop" }),
      success("echo a", "x"),
      success("echo a", "x", { hookEvent: "SessionStart" }),
      success("echo a", "x", { hookEvent: "Stop" }),
    ]),
  ]);
  assert.deepEqual(row?.events, ["SessionStart", "Stop"]);
});

test("aggregateHooks keeps additional context as its own row", () => {
  const rows = aggregateHooks([
    parsed([
      success("SessionStart", "1234567"),
      context(["abc", "de"], { hookName: "SessionStart" }),
      context(["abcd"], { hookEvent: "UserPromptSubmit" }),
      context(["ab"]),
    ]),
  ]);
  assert.deepEqual(rows, [
    { source: "hook_success", key: "SessionStart", events: [], runs: 1, chars: 7, estTokens: 2, sessions: 1, capped: 0, cappedBytes: 0 },
    { source: "additional_context", key: "SessionStart", events: [], runs: 1, chars: 5, estTokens: 1, sessions: 1, capped: 0, cappedBytes: 0 },
    { source: "additional_context", key: "UserPromptSubmit", events: ["UserPromptSubmit"], runs: 1, chars: 4, estTokens: 1, sessions: 1, capped: 0, cappedBytes: 0 },
    { source: "additional_context", key: "unknown", events: [], runs: 1, chars: 2, estTokens: 1, sessions: 1, capped: 0, cappedBytes: 0 },
  ]);
});

test("aggregateHooks ranks by chars with stable ties", () => {
  const rows = aggregateHooks([
    parsed([
      success("echo c", "12"),
      success("echo b", "12"),
      context(["12"], { hookName: "echo b" }),
      success("echo a", "12"),
      success("echo z", "123"),
    ]),
  ]);
  assert.deepEqual(
    rows.map((r) => [r.key, r.source]),
    [
      ["echo z", "hook_success"],
      ["echo a", "hook_success"],
      ["echo b", "additional_context"],
      ["echo b", "hook_success"],
      ["echo c", "hook_success"],
    ],
  );
});

test("aggregateHooks ignores stderr and other kinds", () => {
  assert.deepEqual(aggregateHooks([]), []);
  const rows = aggregateHooks([
    parsed([
      { kind: "stop_hook_summary", hookCount: 1, commands: ["echo s"], hookErrors: [], preventedContinuation: false },
      { kind: "compact_summary", text: "fake" },
      { kind: "skill_listing", content: "fake", names: [], digests: [] },
      success("echo a", "ab", { stderr: "much longer stderr" }),
    ]),
  ]);
  assert.deepEqual(rows, [
    { source: "hook_success", key: "echo a", events: [], runs: 1, chars: 2, estTokens: 1, sessions: 1, capped: 0, cappedBytes: 0 },
  ]);
});

test("aggregateHooks on fixtures", async () => {
  const rows = aggregateHooks(await fixtures());
  // Commands are anonymized filler; only their 8-char prefix is spelled out here.
  assert.deepEqual(
    rows.map((r) => ({ ...r, key: r.source === "hook_success" ? r.key.slice(0, 8) : r.key })),
    [
      { source: "hook_success", key: "5c32faa5", events: ["SessionStart"], runs: 31, chars: 220627, estTokens: 55157, sessions: 12, capped: 0, cappedBytes: 0 },
      { source: "hook_success", key: "eadc6f2c", events: ["SessionStart"], runs: 34, chars: 177752, estTokens: 44438, sessions: 15, capped: 0, cappedBytes: 0 },
      { source: "hook_success", key: "79337748", events: ["SessionStart"], runs: 24, chars: 27988, estTokens: 6997, sessions: 7, capped: 0, cappedBytes: 0 },
      { source: "additional_context", key: "SessionStart", events: ["SessionStart"], runs: 1, chars: 1095, estTokens: 274, sessions: 1, capped: 0, cappedBytes: 0 },
    ],
  );
});

const stop = (commands: string[], rest: { hookCount?: number; hookErrors?: unknown[]; preventedContinuation?: boolean } = {}): Rec => ({
  kind: "stop_hook_summary",
  hookCount: commands.length,
  commands,
  hookErrors: [],
  preventedContinuation: false,
  ...rest,
});

test("stopHooks counts runs, errors and blocks", () => {
  const result = stopHooks([
    parsed([stop(["echo c", "echo b"], { hookErrors: ["fake error", "fake error 2"], preventedContinuation: true }), success("echo z", "x")], "s1"),
    parsed([stop(["echo a", "echo a"]), stop(["echo c"], { hookErrors: ["fake error"] })], "s2"),
  ]);
  // Ties on runs are ordered by command; errors are totals, never attributed to a command.
  assert.deepEqual(result, {
    summaries: 3,
    runs: 5,
    errors: 3,
    blocked: 1,
    commands: [
      { command: "echo a", runs: 2 },
      { command: "echo c", runs: 2 },
      { command: "echo b", runs: 1 },
    ],
  });
});

test("stopHooks uses hookCount for runs", () => {
  const result = stopHooks([parsed([stop(["echo a"], { hookCount: 3 })])]);
  assert.equal(result.runs, 3);
  assert.deepEqual(result.commands, [{ command: "echo a", runs: 1 }]);
});

test("stopHooks on empty input", () => {
  const zero = { summaries: 0, runs: 0, errors: 0, blocked: 0, commands: [] };
  assert.deepEqual(stopHooks([]), zero);
  assert.deepEqual(stopHooks([parsed([success("echo a", "x")])]), zero);
});

test("stopHooks on fixtures", async () => {
  const result = stopHooks(await fixtures());
  assert.deepEqual(
    { ...result, commands: result.commands.map((c) => ({ ...c, command: c.command.slice(0, 8) })) },
    {
      summaries: 177,
      runs: 414,
      errors: 42,
      blocked: 0,
      commands: [
        { command: "a8f6dff4", runs: 354 },
        { command: "9a2a12ca", runs: 60 },
      ],
    },
  );
});

const start = (hookName?: string): Rec => success("echo a", "x", { hookEvent: "SessionStart", hookName });

const boundary = (trigger?: string): Rec => ({ kind: "compact_boundary", trigger });

const causes = (counts: Partial<Record<string, number>> = {}) => ({ startup: 0, resume: 0, compact: 0, clear: 0, unknown: 0, ...counts });

test("refires reads cause from hookName", () => {
  const result = refires([
    parsed([
      start("SessionStart:startup"),
      boundary("auto"),
      start("SessionStart:compact"),
      boundary("manual"),
      start("SessionStart:resume"),
      start("SessionStart:clear"),
    ]),
  ]);
  assert.deepEqual(result, [
    {
      session: "s1",
      runs: 4,
      compactions: 2,
      causes: causes({ startup: 1, compact: 1, resume: 1, clear: 1 }),
      events: [
        { cause: "startup", boundary: null },
        { cause: "compact", boundary: { index: 1, trigger: "auto" } },
        { cause: "resume", boundary: { index: 2, trigger: "manual" } },
        { cause: "clear", boundary: { index: 2, trigger: "manual" } },
      ],
    },
  ]);
});

test("refires prints unknown rather than guessing", () => {
  const result = refires([
    parsed([start(), start("SessionStart"), boundary(), start("SessionStart:weird")]),
  ]);
  assert.deepEqual(result, [
    {
      session: "s1",
      runs: 3,
      compactions: 1,
      causes: causes({ unknown: 3 }),
      events: [
        { cause: "unknown", boundary: null },
        { cause: "unknown", boundary: null },
        { cause: "unknown", boundary: { index: 1, trigger: undefined } },
      ],
    },
  ]);
});

test("refires ignores other events and additional context", () => {
  assert.deepEqual(refires([]), []);
  const other = [
    success("echo a", "x", { hookEvent: "Stop", hookName: "SessionStart:startup" }),
    success("echo a", "x", { hookName: "SessionStart:startup" }),
    context(["x"], { hookEvent: "SessionStart", hookName: "SessionStart:startup" }),
    boundary("auto"),
  ];
  assert.deepEqual(refires([parsed(other)]), []);
  const [entry] = refires([parsed([...other, start("SessionStart:compact")])]);
  assert.equal(entry?.runs, 1);
});

test("refires restarts boundaries per file and sorts by runs then session", () => {
  const result = refires([
    parsed([boundary("auto"), start()], "s3"),
    parsed([start()], "s2"),
    parsed([start(), start()], "s4"),
  ]);
  assert.deepEqual(
    result.map((r) => [r.session, r.runs, r.compactions]),
    [
      ["s4", 2, 0],
      ["s2", 1, 0],
      ["s3", 1, 1],
    ],
  );
  assert.deepEqual(result[1]?.events, [{ cause: "unknown", boundary: null }]);
});

test("refires on fixtures", async () => {
  const result = refires(await fixtures());
  const [first] = result;
  assert.equal(first?.session, "session-11");
  assert.equal(first.runs, 30);
  assert.equal(first.compactions, 9);
  assert.deepEqual(first.causes, causes({ startup: 3, compact: 27 }));
  const tied = first.events.filter((e) => e.cause === "compact").map((e) => e.boundary?.index);
  assert.deepEqual(tied, [1, 2, 3, 4, 5, 6, 7, 8, 9].flatMap((i) => [i, i, i]));
  assert.equal(
    result.reduce((sum, r) => sum + r.runs, 0),
    89,
  );
  const eighth = result.find((r) => r.session === "session-08");
  assert.equal(eighth?.runs, 15);
  assert.equal(eighth?.compactions, 4);
});

test("aggregateHooks counts capped runs", () => {
  const sized = (command: string, content: string, outputSize?: number): Rec => ({
    kind: "hook_success",
    command,
    content,
    stderr: "",
    outputPath: "fake/out.txt",
    ...(outputSize === undefined ? {} : { outputSize }),
  });
  const rows = aggregateHooks([
    parsed([
      success("echo a", "x".repeat(10_000)),
      success("echo a", "x".repeat(9_999)),
      sized("echo a", "preview", 12_345),
      // both reasons: still one capped run
      sized("echo a", "x".repeat(10_000), 5),
      // a path whose size is unknown still counts
      sized("echo b", "ab"),
      context(["x".repeat(10_000)], { hookName: "SessionStart" }),
    ]),
  ]);
  const pick = rows.map(({ key, runs, chars, capped, cappedBytes }) => ({ key, runs, chars, capped, cappedBytes }));
  assert.deepEqual(pick, [
    { key: "echo a", runs: 4, chars: 30_006, capped: 3, cappedBytes: 12_350 },
    { key: "SessionStart", runs: 1, chars: 10_000, capped: 0, cappedBytes: 0 },
    { key: "echo b", runs: 1, chars: 2, capped: 1, cappedBytes: 0 },
  ]);
  assert.deepEqual(Object.keys(rows[0]!), ["source", "key", "events", "runs", "chars", "estTokens", "sessions", "capped", "cappedBytes"]);
});
