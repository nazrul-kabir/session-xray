import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { aggregateHooks, stopHooks } from "../src/hooks.js";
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
    { source: "hook_success", key: "echo a", events: [], runs: 3, chars: 10, estTokens: 3, sessions: 2 },
    { source: "hook_success", key: "echo b", events: [], runs: 1, chars: 6, estTokens: 2, sessions: 1 },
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
    { source: "hook_success", key: "SessionStart", events: [], runs: 1, chars: 7, estTokens: 2, sessions: 1 },
    { source: "additional_context", key: "SessionStart", events: [], runs: 1, chars: 5, estTokens: 1, sessions: 1 },
    { source: "additional_context", key: "UserPromptSubmit", events: ["UserPromptSubmit"], runs: 1, chars: 4, estTokens: 1, sessions: 1 },
    { source: "additional_context", key: "unknown", events: [], runs: 1, chars: 2, estTokens: 1, sessions: 1 },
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
    { source: "hook_success", key: "echo a", events: [], runs: 1, chars: 2, estTokens: 1, sessions: 1 },
  ]);
});

test("aggregateHooks on fixtures", async () => {
  const rows = aggregateHooks(await fixtures());
  // Commands are anonymized filler; only their 8-char prefix is spelled out here.
  assert.deepEqual(
    rows.map((r) => ({ ...r, key: r.source === "hook_success" ? r.key.slice(0, 8) : r.key })),
    [
      { source: "hook_success", key: "5c32faa5", events: ["SessionStart"], runs: 31, chars: 220627, estTokens: 55157, sessions: 12 },
      { source: "hook_success", key: "eadc6f2c", events: ["SessionStart"], runs: 34, chars: 177752, estTokens: 44438, sessions: 15 },
      { source: "hook_success", key: "79337748", events: ["SessionStart"], runs: 24, chars: 27988, estTokens: 6997, sessions: 7 },
      { source: "additional_context", key: "SessionStart", events: ["SessionStart"], runs: 1, chars: 1095, estTokens: 274, sessions: 1 },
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
