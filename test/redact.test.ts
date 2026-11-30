import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseFile, type ParsedFile, type Rec } from "../src/parse/records.js";
import { HOOK_EVENTS, hash, redactEvent, redactModel, redactReport, redactSession, redactTimeline, redactTrigger } from "../src/redact.js";
import { buildReport, type Report } from "../src/report.js";
import { timeline, type TimelineEvent } from "../src/show.js";
import { fixtureSecrets, redactedLeaks } from "./leak.js";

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
  return { file: join("fake", "CANARY-SESSION.jsonl"), records, lines: records.length, bad: 0, duplicates: 0, unknown: {} };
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
  };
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
