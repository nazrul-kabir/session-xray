import assert from "node:assert/strict";
import fs, { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { Transcript } from "../src/discover.js";
import { decode, dedupeAssistant, parseFile, parseTranscripts, type Rec } from "../src/parse/records.js";

const dir = mkdtempSync(join(tmpdir(), "session-xray-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const base = { timestamp: "2030-01-01T00:00:00.000Z", version: "2.1.300", sessionId: "fake-session" };
const attachment = (a: Record<string, unknown>) => ({ type: "attachment", attachment: a, ...base });
const system = (subtype: string, rest: Record<string, unknown>) => ({ type: "system", subtype, ...rest, ...base });

// Drops keys set to undefined first: an absent optional field may be omitted or set to undefined.
function decodesTo(raw: Record<string, unknown>, expected: Record<string, unknown>) {
  const record = decode(raw);
  assert.ok(record, "expected a record, got null");
  assert.deepEqual(Object.fromEntries(Object.entries(record).filter(([, v]) => v !== undefined)), expected);
}

test("decodes hook_success", () => {
  const fields = {
    command: "echo hi",
    hookEvent: "SessionStart",
    hookName: "SessionStart:startup",
    content: "hi",
    stderr: "oops",
    exitCode: 0,
    durationMs: 12,
  };
  decodesTo(attachment({ type: "hook_success", stdout: "other", ...fields }), {
    kind: "hook_success",
    ...fields,
    ...base,
  });
});

test("decodes hook_additional_context", () => {
  const fields = { content: ["one", "two"], hookName: "UserPromptSubmit", hookEvent: "UserPromptSubmit" };
  decodesTo(attachment({ type: "hook_additional_context", ...fields }), {
    kind: "hook_additional_context",
    ...fields,
    ...base,
  });
});

test("decodes stop_hook_summary", () => {
  const raw = system("stop_hook_summary", {
    hookCount: 2,
    hookInfos: [{ command: "echo a", durationMs: 1 }, { command: "echo b" }],
    hookErrors: ["fake error"],
    preventedContinuation: true,
  });
  decodesTo(raw, {
    kind: "stop_hook_summary",
    hookCount: 2,
    commands: ["echo a", "echo b"],
    hookErrors: ["fake error"],
    preventedContinuation: true,
    ...base,
  });
});

test("decodes compact_boundary", () => {
  const compactMetadata = { trigger: "auto", preTokens: 100, postTokens: 10, cumulativeDroppedTokens: 90 };
  decodesTo(system("compact_boundary", { compactMetadata }), { kind: "compact_boundary", ...compactMetadata, ...base });
});

test("decodes compact_summary", () => {
  const raw = (content: unknown) => ({
    type: "user",
    isCompactSummary: true,
    message: { role: "user", content },
    ...base,
  });
  decodesTo(raw("fake summary"), { kind: "compact_summary", text: "fake summary", ...base });

  const record = decode(
    raw([
      { type: "text", text: "part one" },
      { type: "image", text: "not a text block" },
      { type: "text", text: "part two" },
    ]),
  );
  assert.equal(record?.kind, "compact_summary");
  assert.match((record as { text: string }).text, /^part one\s*part two$/);

  assert.equal(decode({ type: "user", message: { role: "user", content: "plain prompt" }, ...base }), null);
});

test("decodes skill_listing", () => {
  const fields = {
    content: "- fake-skill: does nothing",
    skillCount: 1,
    isInitial: true,
    names: ["fake-skill"],
    digests: ["abc123"],
  };
  decodesTo(attachment({ type: "skill_listing", ...fields }), { kind: "skill_listing", ...fields, ...base });
});

test("decodes invoked_skills", () => {
  const skills = [{ name: "fake-skill", path: "fake/SKILL.md", content: "fake body" }];
  decodesTo(attachment({ type: "invoked_skills", skills }), { kind: "invoked_skills", skills, ...base });
});

test("decodes assistant", () => {
  const usage = { input_tokens: 1, output_tokens: 2, cache_creation: { ephemeral_5m_input_tokens: 3 } };
  const raw = {
    type: "assistant",
    requestId: "req_fake",
    message: { id: "msg_fake", model: "claude-fake-1", role: "assistant", usage, content: [] },
    ...base,
  };
  decodesTo(raw, {
    kind: "assistant",
    messageId: "msg_fake",
    requestId: "req_fake",
    model: "claude-fake-1",
    usage,
    ...base,
  });
});

test("decodes cost_state", () => {
  // cost-state records carry no version field.
  const common = { timestamp: base.timestamp, sessionId: base.sessionId };
  const raw = {
    type: "cost-state",
    totalCostUSD: 1.5,
    modelUsage: { "claude-fake-1": { costUSD: 1, inputTokens: 5 }, "claude-fake-2": { costUSD: 0.5 } },
    ...common,
  };
  decodesTo(raw, {
    kind: "cost_state",
    totalCostUSD: 1.5,
    modelCosts: { "claude-fake-1": 1, "claude-fake-2": 0.5 },
    ...common,
  });
});

test("hook_success falls back to stdout", () => {
  const read = (fields: Record<string, unknown>) =>
    decode(attachment({ type: "hook_success", command: "echo hi", ...fields })) as { content: string; stderr: string };
  assert.equal(read({ stdout: "from stdout" }).content, "from stdout");
  assert.equal(read({ content: 5, stdout: "from stdout" }).content, "from stdout");
  assert.equal(read({}).content, "");
  assert.equal(read({}).stderr, "");
});

test("returns null for unknown types", () => {
  assert.equal(decode({ type: "queue-operation" }), null);
  assert.equal(decode(attachment({ type: "date" })), null);
  assert.equal(decode(system("turn_duration", { durationMs: 1 })), null);
});

test("returns null when a required field is missing", () => {
  const cases: Record<string, unknown>[] = [
    attachment({ type: "hook_success", content: "hi" }),
    attachment({ type: "hook_additional_context", content: "not an array" }),
    system("stop_hook_summary", { hookCount: "1" }),
    system("compact_boundary", {}),
    system("compact_boundary", { compactMetadata: [] }),
    attachment({ type: "skill_listing", content: ["not a string"] }),
    attachment({ type: "invoked_skills" }),
    { type: "assistant", message: { model: "claude-fake-1" } },
    { type: "assistant", message: { id: 7 } },
    { type: "cost-state", modelUsage: {} },
  ];
  for (const raw of cases) assert.equal(decode(raw), null, JSON.stringify(raw));
});

test("never throws on junk", () => {
  const cases: Record<string, unknown>[] = [
    {},
    { type: 5 },
    { type: "attachment", attachment: null },
    { type: "system", subtype: "compact_boundary", compactMetadata: "x" },
    { type: "assistant", message: null },
  ];
  for (const raw of cases) assert.equal(decode(raw), null, JSON.stringify(raw));

  // Junk nested inside a known shape must not throw either.
  assert.doesNotThrow(() => {
    decode({ type: "user", isCompactSummary: true, message: null });
    decode({ type: "user", isCompactSummary: true, message: { content: [null, 1] } });
    decode({ type: "cost-state", totalCostUSD: 1, modelUsage: { a: null } });
    decode(system("stop_hook_summary", { hookCount: 1, hookInfos: [null, 1] }));
    decode(attachment({ type: "invoked_skills", skills: [null, 1] }));
  });
});

test("wrong-typed optional fields become undefined", () => {
  const record = decode({
    type: "attachment",
    attachment: {
      type: "hook_success",
      command: "echo hi",
      hookEvent: 1,
      hookName: {},
      stderr: 5,
      exitCode: "0",
      durationMs: null,
    },
    timestamp: 1,
    version: 2,
    sessionId: false,
  }) as unknown as Record<string, unknown>;
  assert.equal(record.kind, "hook_success");
  for (const key of ["hookEvent", "hookName", "exitCode", "durationMs", "timestamp", "version", "sessionId"]) {
    assert.equal(record[key], undefined, key);
  }
  assert.equal(record.stderr, "");
});

test("wrong-typed arrays become empty and wrong-typed items are dropped", () => {
  decodesTo(attachment({ type: "hook_additional_context", content: ["ok", 1, null] }), {
    kind: "hook_additional_context",
    content: ["ok"],
    ...base,
  });

  const hookInfos = [null, { command: 5 }, { command: "echo a" }];
  decodesTo(system("stop_hook_summary", { hookCount: 1, hookInfos, hookErrors: "x" }), {
    kind: "stop_hook_summary",
    hookCount: 1,
    commands: ["echo a"],
    hookErrors: [],
    preventedContinuation: false,
    ...base,
  });

  const listing = { type: "skill_listing", content: "list", names: ["a", 2], digests: {}, skillCount: "1", isInitial: "yes" };
  decodesTo(attachment(listing), { kind: "skill_listing", content: "list", names: ["a"], digests: [], ...base });

  const skill = { name: "fake-skill", path: "fake/SKILL.md", content: "body" };
  decodesTo(attachment({ type: "invoked_skills", skills: [null, "x", skill] }), {
    kind: "invoked_skills",
    skills: [skill],
    ...base,
  });
});

test("parseFile counts unknown types by version", async () => {
  const v = { version: "2.1.300" };
  const user = { type: "user", message: { role: "user", content: "fake" } };
  const lines = [
    { type: "assistant", message: { id: "msg_fake" }, ...v },
    attachment({ type: "hook_success", command: "echo hi" }),
    { ...user, ...v },
    { ...user, ...v },
    { ...user, version: "2.1.301" },
    { type: "attachment", attachment: { type: "date" }, ...v },
    { type: "system", subtype: "turn_duration" },
    { type: "assistant", message: {}, ...v },
    { note: "no type", ...v },
  ].map((line) => JSON.stringify(line));
  const file = join(dir, "mixed.jsonl");
  writeFileSync(file, [...lines, "not json"].join("\n") + "\n", "utf8");

  const parsed = await parseFile(file);
  assert.equal(parsed.file, file);
  assert.deepEqual(
    parsed.records.map((r) => r.kind),
    ["assistant", "hook_success"],
  );
  assert.equal(parsed.lines, 10);
  assert.equal(parsed.bad, 1);
  assert.deepEqual(parsed.unknown, {
    user: { "2.1.300": 2, "2.1.301": 1 },
    "attachment:date": { "2.1.300": 1 },
    "system:turn_duration": { none: 1 },
    assistant: { "2.1.300": 1 },
    "?": { "2.1.300": 1 },
  });
});

const assistant = (id: string, requestId: string): Rec => ({ kind: "assistant", messageId: id, requestId });
const hook: Rec = { kind: "hook_success", command: "echo hi", content: "", stderr: "" };

test("dedupeAssistant keeps the first per message.id", () => {
  const a1 = assistant("msg_a", "req_1");
  const b1 = assistant("msg_b", "req_3");
  const input = [a1, hook, assistant("msg_a", "req_2"), b1, assistant("msg_a", "req_4")];
  assert.deepEqual(dedupeAssistant(input), { records: [a1, hook, b1], duplicates: 2 });
});

test("dedupeAssistant passes non-assistant records through", () => {
  // Identical non-assistant records are not duplicates.
  const input: Rec[] = [hook, hook, { kind: "compact_summary", text: "fake" }, { kind: "compact_summary", text: "fake" }];
  assert.deepEqual(dedupeAssistant(input), { records: input, duplicates: 0 });
});

const writeAssistants = (name: string, ids: string[]) => {
  const file = join(dir, name);
  const lines = ids.map((id, i) => JSON.stringify({ type: "assistant", requestId: `req_${i}`, message: { id } }));
  writeFileSync(file, lines.join("\n") + "\n", "utf8");
  return file;
};

test("parseFile dedupes", async () => {
  const parsed = await parseFile(writeAssistants("dupes.jsonl", ["msg_a", "msg_a", "msg_b", "msg_a"]));
  assert.deepEqual(
    parsed.records.map((r) => r.kind === "assistant" && [r.messageId, r.requestId]),
    [
      ["msg_a", "req_0"],
      ["msg_b", "req_2"],
    ],
  );
  assert.equal(parsed.duplicates, 2);
  assert.equal(parsed.lines, 4);
  assert.deepEqual(parsed.unknown, {});
});

test("parseFile dedupes within one file only", async () => {
  for (const name of ["first.jsonl", "second.jsonl"]) {
    const parsed = await parseFile(writeAssistants(name, ["msg_shared"]));
    assert.equal(parsed.records.length, 1);
    assert.equal(parsed.duplicates, 0);
  }
});

const transcript = (file: string, sessionId: string): Transcript => ({ file, project: "proj-fake", sessionId, size: 0, mtimeMs: 0 });

test("parseTranscripts skips unreadable files", async () => {
  const fixture = join(dir, "session-08.jsonl");
  copyFileSync(new URL("fixtures/sessions/session-08.jsonl", import.meta.url), fixture);
  const missing = transcript(join(dir, "gone.jsonl"), "gone");
  const skipped: [Transcript, string][] = [];
  const parsed = await parseTranscripts([missing, transcript(fixture, "session-08")], (t, code) => skipped.push([t, code]));
  assert.deepEqual(parsed.map((p) => p.file), [fixture]);
  assert.deepEqual(skipped, [[missing, "ENOENT"]]);
});

test("parseTranscripts never passes an error message on as the code", async () => {
  // An error with no code, and one whose code is not a plain constant.
  const failing = (error: Error): Transcript => ({
    ...transcript("", "bad"),
    get file(): string {
      throw error;
    },
  });
  const codes: string[] = [];
  const list = [failing(new Error("CANARY /fake/path")), failing(Object.assign(new Error("x"), { code: "CANARY /fake/path" }))];
  assert.deepEqual(await parseTranscripts(list, (_, code) => codes.push(code)), []);
  assert.deepEqual(codes, ["error", "error"]);
});

test("decodes outputPath from persistedOutputPath on hook_success only", () => {
  const read = (a: Record<string, unknown>) => decode(attachment(a)) as unknown as Record<string, unknown>;
  const hook = { type: "hook_success", command: "echo hi" };
  assert.equal(read({ ...hook, persistedOutputPath: "fake/out.txt" }).outputPath, "fake/out.txt");
  assert.equal(read({ ...hook, persistedOutputPath: 5 }).outputPath, undefined);
  assert.equal(read(hook).outputPath, undefined);
  const extra = { type: "hook_additional_context", content: [], persistedOutputPath: "fake/out.txt" };
  assert.equal(read(extra).outputPath, undefined);
});

test("parseFile sizes referenced hook output", async (t) => {
  const project = join(dir, "proj-sized");
  const results = join(project, "s1", "tool-results");
  mkdirSync(results, { recursive: true });
  const inside = join(results, "hook-out.txt");
  writeFileSync(inside, "x".repeat(12_345));
  const outside = join(project, "outside.txt");
  writeFileSync(outside, "y".repeat(77));
  const hook = (persistedOutputPath?: string) =>
    attachment({ type: "hook_success", command: "echo a", content: "preview", persistedOutputPath, persistedOutputSize: 999_999 });
  const file = join(project, "s1.jsonl");
  const paths = [inside, "tool-results/hook-out.txt", outside, "../outside.txt", join(results, "gone.txt"), undefined];
  writeFileSync(file, paths.map((p) => JSON.stringify(hook(p)) + "\n").join(""));

  // Spies on node:fs: only the transcript may be opened, and nothing outside the session dir may be stat'ed.
  const stats: string[] = [];
  const reads: string[] = [];
  const spy = (name: "statSync" | "openSync" | "open" | "readFileSync" | "createReadStream", log: string[]) => {
    const real = fs[name] as (...args: unknown[]) => unknown;
    t.mock.method(fs, name, ((...args: unknown[]) => {
      log.push(String(args[0]));
      return real(...args);
    }) as never);
  };
  spy("statSync", stats);
  for (const name of ["openSync", "open", "readFileSync", "createReadStream"] as const) spy(name, reads);
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  const sizes = (parsed: Awaited<ReturnType<typeof parseFile>>) =>
    parsed.records.map((rec) => (rec as unknown as { outputSize?: number }).outputSize);
  const parsed = await parseFile(file);
  assert.deepEqual(sizes(parsed), [12_345, 12_345, undefined, undefined, undefined, undefined]);
  assert.ok(parsed.records.every((rec) => rec.kind === "hook_success" && rec.content === "preview"), "content changed");
  assert.ok(!stats.some((p) => p.includes("outside.txt")), "stat outside the session dir");
  assert.deepEqual(reads.filter((p) => p !== file), [], "a referenced file was opened");

  // An explicit session dir replaces the default one.
  assert.deepEqual(sizes(await parseFile(file, join(project, "other"))), paths.map(() => undefined));
});

test("parseTranscripts parses each parent and then its subagents", async () => {
  const project = join(dir, "proj-sub");
  const subagents = join(project, "s1", "subagents");
  const results = join(project, "s1", "tool-results");
  mkdirSync(subagents, { recursive: true });
  mkdirSync(results);
  writeFileSync(join(results, "out.txt"), "x".repeat(321));
  const line = (extra: Record<string, unknown> = {}) =>
    JSON.stringify(attachment({ type: "hook_success", command: "echo a", content: "x", ...extra })) + "\n";
  const first = join(project, "s1.jsonl");
  const second = join(project, "s2.jsonl");
  const a = join(subagents, "agent-a1.jsonl");
  const b = join(subagents, "agent-b2.jsonl");
  writeFileSync(first, line());
  writeFileSync(second, line());
  // A subagent's output files are in its parent's session dir.
  writeFileSync(a, line({ persistedOutputPath: "tool-results/out.txt" }));
  writeFileSync(b, line());

  const parsed = await parseTranscripts([transcript(first, "s1"), transcript(second, "s2")], () => assert.fail("nothing to skip"));
  assert.deepEqual(
    parsed.map((p) => [p.file, (p as { parent?: string }).parent]),
    [
      [first, undefined],
      [a, first],
      [b, first],
      [second, undefined],
    ],
  );
  const [record] = parsed[1]!.records;
  assert.equal(record?.kind === "hook_success" && record.outputSize, 321);
});
