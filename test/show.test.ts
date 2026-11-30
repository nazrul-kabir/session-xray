import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { aggregateHooks } from "../src/hooks.js";
import { parseFile, type ParsedFile, type Rec } from "../src/parse/records.js";
import { formatTimeline, timeline, type TimelineEvent } from "../src/show.js";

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

const hookRun = (rest: Partial<Extract<TimelineEvent, { type: "hook" }>> = {}): TimelineEvent => ({
  type: "hook",
  source: "hook_success",
  key: "echo a",
  chars: 1,
  ...rest,
});

// Output lines without the header; a trailing newline is tolerated.
const rows = (list: TimelineEvent[]) => formatTimeline("s1", list).trimEnd().split("\n").slice(1);

test("formatTimeline header counts each type", () => {
  const list: TimelineEvent[] = [
    ...Array.from({ length: 1000 }, () => hookRun()),
    { type: "compaction", index: 1 },
    { type: "compaction", index: 2 },
    { type: "skill_listing", chars: 1 },
  ];
  assert.equal(formatTimeline("s1", list).split("\n")[0], "s1: 1,000 hook runs, 2 compactions, 1 skill listings");
});

test("formatTimeline formats hook, compaction and listing lines", () => {
  const timestamp = "2026-01-01T00:00:00.000Z";
  const lines = rows([
    // An offset timestamp must print as UTC.
    hookRun({ timestamp: "2026-01-01T02:00:00.000+02:00", name: "SessionStart:startup", event: "SessionStart", chars: 1234 }),
    hookRun({ timestamp, source: "additional_context", key: "PostToolUse", event: "PostToolUse", chars: 5 }),
    hookRun({ timestamp, key: "echo b" }),
    { type: "compaction", timestamp, index: 1, trigger: "auto", preTokens: 391337, postTokens: 15663 },
    { type: "skill_listing", timestamp, chars: 2345, skillCount: 7, isInitial: false },
    { type: "skill_listing", timestamp, chars: 10, isInitial: true },
    { type: "skill_listing", timestamp, chars: 11 },
  ]);
  assert.equal(lines.length, 7);
  for (const line of lines) assert.ok(line.startsWith("2026-01-01 00:00:00 "), line);
  const [run, context, unnamed, compaction, resend, initial, plain] = lines as [string, string, string, string, string, string, string];

  for (const part of ["hook", "SessionStart:startup", "1,234 chars", "echo a"]) assert.ok(run.includes(part), `${part}: ${run}`);
  // No hook name: the event stands in. Neither: "-".
  for (const part of ["context", "PostToolUse", "5 chars"]) assert.ok(context.includes(part), `${part}: ${context}`);
  assert.ok(unnamed.includes("hook") && unnamed.includes(" - "), unnamed);
  assert.ok(compaction.includes("compact #1 auto 391,337 -> 15,663 tokens"), compaction);
  for (const part of ["skills", "2,345 chars", "7 skills", "re-send"]) assert.ok(resend.includes(part), `${part}: ${resend}`);
  for (const part of ["skills", "10 chars", "initial"]) assert.ok(initial.includes(part), `${part}: ${initial}`);
  assert.doesNotMatch(initial, /re-send|\d skills/);
  for (const part of ["skills", "11 chars"]) assert.ok(plain.includes(part), `${part}: ${plain}`);
  assert.doesNotMatch(plain, /re-send|initial|\d skills/);
});

test("formatTimeline handles missing timestamps and fields", () => {
  const lines = rows([
    hookRun(),
    hookRun({ timestamp: "not a date" }),
    hookRun({ timestamp: "2026-01-01T00:00:00.000Z" }),
    { type: "compaction", index: 1 },
    { type: "compaction", index: 2, preTokens: 1000 },
    { type: "compaction", index: 3, postTokens: 10 },
  ]);
  const [missing, bad, dated, none, noPost, noPre] = lines as [string, string, string, string, string, string];
  const padded = "-".padEnd(19);
  assert.ok(missing.startsWith(padded), missing);
  assert.ok(bad.startsWith(padded), bad);
  // Same width as a real time, so the columns line up.
  assert.equal(missing, dated.replace("2026-01-01 00:00:00", padded));
  assert.ok(none.includes("compact #1 ? ? -> ? tokens"), none);
  assert.ok(noPost.includes("compact #2 ? 1,000 -> ? tokens"), noPost);
  assert.ok(noPre.includes("compact #3 ? ? -> 10 tokens"), noPre);
});

test("formatTimeline strips control chars and truncates keys", () => {
  const [dirty, long, exact] = rows([
    hookRun({ key: "echo \x1b[31m a\nb" }),
    hookRun({ key: "k".repeat(100) }),
    hookRun({ key: "j".repeat(60) }),
  ]) as [string, string, string];
  assert.ok(dirty.includes("echo  [31m a b"), dirty);
  assert.ok(long.includes(`${"k".repeat(57)}...`), long);
  assert.ok(!long.includes("k".repeat(58)), long);
  assert.ok(exact.includes("j".repeat(60)), exact);
});

test("formatTimeline strips control chars from every transcript-derived value", () => {
  const evil = (tag: string) => `${tag}\x1b\x07\r\n\t\x00\x7f\x9b${tag}end`;
  const list: TimelineEvent[] = [
    hookRun({ timestamp: evil("time"), key: evil("key"), name: evil("name"), event: "SessionStart" }),
    hookRun({ source: "additional_context", key: evil("ctx"), event: evil("event") }),
    { type: "compaction", index: 1, trigger: evil("trigger") },
  ];
  const text = formatTimeline(evil("session"), list).trimEnd();
  // "\n" is the only control character, and only as the line separator.
  assert.doesNotMatch(text, /[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
  assert.equal(text.split("\n").length, 1 + list.length);
  for (const tag of ["session", "key", "name", "ctx", "event", "trigger"]) assert.ok(text.includes(`${tag} ${tag}end`), tag);
});

test("formatTimeline with no events", () => {
  const lines = formatTimeline("s1", []).trimEnd().split("\n");
  assert.equal(lines[0], "s1: 0 hook runs, 0 compactions, 0 skill listings");
  assert.match(lines.slice(1).join("\n"), /no events/i);
});

test("formatTimeline on session-08 fixture", async () => {
  const file = await parseFile(fileURLToPath(new URL("fixtures/sessions/session-08.jsonl", import.meta.url)));
  const list = timeline(file);
  const text = formatTimeline("session-08", list).trimEnd();
  const [header, ...lines] = text.split("\n");
  assert.equal(header, "session-08: 15 hook runs, 4 compactions, 6 skill listings");
  for (const part of ["391,337 -> 15,663", "manual", "re-send"]) assert.ok(text.includes(part), part);
  assert.ok(!text.includes("\x1b"));
  assert.ok(!text.includes(file.file) && !text.includes(".jsonl"), "prints a file path");
  assert.equal(lines.length, 25);
  list.forEach((event, i) => {
    const time = new Date(event.timestamp!).toISOString().slice(0, 19).replace("T", " ");
    const part = event.type === "compaction" ? `compact #${event.index} ` : `${event.chars.toLocaleString("en-US")} chars`;
    assert.ok(lines[i]!.startsWith(time) && lines[i]!.includes(part), `line ${i + 1}: ${lines[i]}`);
  });
});
