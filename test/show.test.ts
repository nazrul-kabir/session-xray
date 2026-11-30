import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { aggregateHooks } from "../src/hooks.js";
import { parseFile, type ParsedFile, type Rec } from "../src/parse/records.js";
import { timeline } from "../src/show.js";

const parsed = (records: Rec[], name = "s1"): ParsedFile => ({
  file: join("fake", `${name}.jsonl`),
  records,
  lines: records.length,
  bad: 0,
  duplicates: 0,
  unknown: {},
});

const hook = (command: string, content: string, rest: { timestamp?: string; hookEvent?: string; hookName?: string } = {}): Rec => ({
  kind: "hook_success",
  command,
  content,
  stderr: "",
  ...rest,
});

const boundary = (rest: { timestamp?: string; trigger?: string; preTokens?: number; postTokens?: number } = {}): Rec => ({
  kind: "compact_boundary",
  ...rest,
});

const listing = (content: string, rest: { timestamp?: string; skillCount?: number; isInitial?: boolean } = {}): Rec => ({
  kind: "skill_listing",
  content,
  names: [],
  digests: [],
  ...rest,
});

// Absent and undefined optional fields are equivalent.
const events = (file: ParsedFile): Record<string, unknown>[] => JSON.parse(JSON.stringify(timeline(file)));

const at = (second: number) => `2026-01-01T00:00:0${second}.000Z`;

test("timeline keeps file order across kinds", () => {
  const result = events(
    parsed([
      hook("echo a", "x", { timestamp: at(4) }),
      boundary({ timestamp: at(3), trigger: "auto", preTokens: 100, postTokens: 10 }),
      listing("yy", { timestamp: at(2) }),
      hook("echo b", "z", { timestamp: at(1) }),
    ]),
  );
  assert.deepEqual(
    result.map((e) => e.type),
    ["hook", "compaction", "skill_listing", "hook"],
  );
  assert.deepEqual(
    result.map((e) => e.timestamp),
    [at(4), at(3), at(2), at(1)],
  );
});

test("timeline copies listing fields and keeps records without a timestamp", () => {
  assert.deepEqual(events(parsed([listing("abcd", { skillCount: 2, isInitial: false }), listing("ab"), boundary(), hook("echo a", "x")])), [
    { type: "skill_listing", chars: 4, skillCount: 2, isInitial: false },
    { type: "skill_listing", chars: 2 },
    { type: "compaction", index: 1 },
    { type: "hook", source: "hook_success", key: "echo a", chars: 1 },
  ]);
});

test("timeline numbers compactions and keeps token counts", () => {
  const result = events(
    parsed([
      boundary({ timestamp: at(1), trigger: "auto", preTokens: 100, postTokens: 10 }),
      hook("echo a", "x"),
      boundary({ preTokens: 200, postTokens: 20 }),
    ]),
  );
  assert.deepEqual(
    result.filter((e) => e.type === "compaction"),
    [
      { type: "compaction", timestamp: at(1), index: 1, trigger: "auto", preTokens: 100, postTokens: 10 },
      { type: "compaction", index: 2, preTokens: 200, postTokens: 20 },
    ],
  );
});

test("timeline hook keys match aggregateHooks", () => {
  const file = parsed([
    hook("echo a", "1234", { hookEvent: "SessionStart", hookName: "SessionStart:startup" }),
    { kind: "hook_additional_context", content: ["abc", "de"], hookName: "SessionStart" },
    { kind: "hook_additional_context", content: ["a"], hookEvent: "PostToolUse" },
    { kind: "hook_additional_context", content: ["ab"] },
  ]);
  const result = events(file);
  assert.deepEqual(result, [
    { type: "hook", source: "hook_success", key: "echo a", event: "SessionStart", name: "SessionStart:startup", chars: 4 },
    { type: "hook", source: "additional_context", key: "SessionStart", name: "SessionStart", chars: 5 },
    { type: "hook", source: "additional_context", key: "PostToolUse", event: "PostToolUse", chars: 1 },
    { type: "hook", source: "additional_context", key: "unknown", chars: 2 },
  ]);
  const id = (r: { source?: unknown; key?: unknown; chars?: unknown }) => `${r.source} ${r.key} ${r.chars}`;
  assert.deepEqual(result.map(id).sort(), aggregateHooks([file]).map(id).sort());
});

test("timeline ignores other kinds", () => {
  const file = parsed([
    { kind: "stop_hook_summary", hookCount: 1, commands: ["echo a"], hookErrors: [], preventedContinuation: false },
    { kind: "cost_state", totalCostUSD: 1, modelCosts: { "claude-fake-1": 1 } },
    { kind: "assistant", messageId: "m1", model: "claude-fake-1" },
    { kind: "invoked_skills", skills: [{ name: "fake-skill", path: "fake", content: "x" }] },
    { kind: "compact_summary", text: "x" },
  ]);
  assert.deepEqual(events(file), []);
});

test("timeline on fixtures", async () => {
  const counts = [3, 9, 2, 3, 2, 3, 9, 25, 13, 2, 49, 4, 15, 3, 3];
  const files = await Promise.all(
    counts.map((_, i) =>
      parseFile(fileURLToPath(new URL(`fixtures/sessions/session-${String(i + 1).padStart(2, "0")}.jsonl`, import.meta.url))),
    ),
  );
  assert.deepEqual(
    files.map((file) => events(file).length),
    counts,
  );

  const first = events(files[7]!).slice(0, 6);
  assert.deepEqual(
    first.map((e) => e.type),
    ["hook", "hook", "hook", "skill_listing", "skill_listing", "compaction"],
  );
  assert.deepEqual(
    first.slice(0, 5).map((e) => e.chars),
    [5228, 7117, 1156, 29979, 942],
  );
  assert.deepEqual(
    first.slice(3, 5).map((e) => e.isInitial),
    [true, false],
  );
  const { index, trigger, preTokens, postTokens } = first[5]!;
  assert.deepEqual({ index, trigger, preTokens, postTokens }, { index: 1, trigger: "auto", preTokens: 391337, postTokens: 15663 });
});
