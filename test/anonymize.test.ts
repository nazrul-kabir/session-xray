import assert from "node:assert/strict";
import { test } from "node:test";
import { anonymizeRecord } from "../scripts/anonymize.js";
import { decode } from "../src/parse/records.js";
import { leaks } from "./leak.js";

type Obj = Record<string, any>;

const PREFIX = "This session is being continued";
const run = (raw: Obj, key = "fake-key") => anonymizeRecord(raw, key) as Obj;

const PROMPT = "my secret prompt";
const COMMAND = "C:\\fake\\hook.sh";
const CWD = "/home/fake";
const OUTPUT = "hidden hook output for fake@example.com";
const SKILL = "private-skill-name";

const common = {
  version: "2.1.300",
  timestamp: "2030-01-01T00:00:00.000Z",
  sessionId: "fake-session-identifier",
  cwd: CWD,
  gitBranch: "secret-branch",
  isSidechain: false,
};
const attachment = (a: Obj): Obj => ({ type: "attachment", attachment: a, ...common });
const hookSuccess = (extra: Obj = {}) =>
  attachment({
    type: "hook_success",
    command: COMMAND,
    content: OUTPUT,
    stdout: OUTPUT,
    stderr: "hidden error text",
    hookEvent: "SessionStart",
    hookName: "SessionStart:startup",
    exitCode: 2,
    durationMs: 34,
    toolUseID: "toolu_secret",
    ...extra,
  });

// One synthetic record per decoded shape, plus a plain user record.
const additionalContext = attachment({
  type: "hook_additional_context",
  content: [OUTPUT, PROMPT],
  hookName: "UserPromptSubmit",
  hookEvent: "UserPromptSubmit",
});
const stopSummary: Obj = {
  type: "system",
  subtype: "stop_hook_summary",
  hookCount: 1,
  hookInfos: [{ command: COMMAND, durationMs: 5 }],
  hookErrors: ["hidden hook failure"],
  preventedContinuation: true,
  ...common,
};
const boundary: Obj = {
  type: "system",
  subtype: "compact_boundary",
  content: PROMPT,
  compactMetadata: { trigger: "manual", preTokens: 100, postTokens: 10, cumulativeDroppedTokens: 90, secretField: CWD },
  ...common,
};
const compactSummary: Obj = {
  type: "user",
  isCompactSummary: true,
  message: { role: "user", content: `${PREFIX} from: ${PROMPT}` },
  ...common,
};
const skillListing = attachment({
  type: "skill_listing",
  content: `- ${SKILL}: ${PROMPT}`,
  names: [SKILL],
  digests: ["secret digest value"],
  skillCount: 1,
  isInitial: true,
});
const invokedSkills = attachment({
  type: "invoked_skills",
  skills: [{ name: SKILL, path: `${CWD}/SKILL.md`, content: PROMPT }],
});
const assistant: Obj = {
  type: "assistant",
  requestId: "req_secret_identifier",
  message: {
    id: "msg_secret_identifier",
    model: "claude-fake-1",
    role: "assistant",
    content: [{ type: "text", text: PROMPT }],
    usage: {
      input_tokens: 1,
      output_tokens: 2,
      service_tier: "secret tier",
      cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 4 },
    },
  },
  ...common,
};
const costState: Obj = {
  type: "cost-state",
  sessionId: common.sessionId,
  timestamp: common.timestamp,
  totalCostUSD: 1.5,
  totalLinesAdded: 7,
  cwd: CWD,
  modelUsage: {
    "claude-fake-1": { costUSD: 1, inputTokens: 5, label: PROMPT },
    "my-private-model": { costUSD: 0.5 },
  },
};
const userPrompt: Obj = { type: "user", message: { role: "user", content: PROMPT }, ...common };

const shapes = [
  hookSuccess(),
  additionalContext,
  stopSummary,
  boundary,
  compactSummary,
  skillListing,
  invokedSkills,
  assistant,
  costState,
  userPrompt,
];

const originals = [
  PROMPT,
  COMMAND,
  CWD,
  OUTPUT,
  SKILL,
  "hidden error text",
  "hidden hook failure",
  "secret digest value",
  "secret-branch",
  "secret tier",
  "secretField",
  "toolu_secret",
  "req_secret_identifier",
  "msg_secret_identifier",
  "fake-session-identifier",
  "my-private-model",
];

test("filler keeps length and is deterministic", () => {
  const first = run(hookSuccess());
  assert.deepEqual(run(hookSuccess()), first);
  for (const field of ["command", "content", "stdout", "stderr"]) {
    assert.equal(first.attachment[field].length, hookSuccess().attachment[field].length, field);
    assert.match(first.attachment[field], /^[0-9a-f]{8}x*$/, field);
  }
  // Equal inputs give equal filler, across fields and across records.
  assert.equal(first.attachment.content, first.attachment.stdout);
  assert.equal(run(stopSummary).hookInfos[0].command, first.attachment.command);
  assert.notEqual(first.attachment.command.slice(0, 8), first.attachment.content.slice(0, 8));

  const short = run(hookSuccess({ command: "ls", content: "", stdout: "" }));
  assert.match(short.attachment.command, /^[0-9a-f]{2}$/);
  assert.equal(short.attachment.content, "");
});

test("different keys give different filler", () => {
  const a = run(hookSuccess(), "key-one");
  const b = run(hookSuccess(), "key-two");
  assert.notEqual(a.attachment.command, b.attachment.command);
  assert.notEqual(a.sessionId, b.sessionId);
});

test("no original text survives", () => {
  for (const raw of shapes) {
    const output = JSON.stringify(run(raw));
    for (const original of originals) {
      const escaped = JSON.stringify(original).slice(1, -1);
      assert.ok(!output.includes(escaped), `${original} survived in ${output}`);
    }
  }
});

test("drops unknown fields and real object keys", () => {
  const raw = {
    type: "file-history-snapshot",
    messageId: "msg_secret_identifier",
    snapshot: { trackedFileBackups: { "/home/fake/notes.md": { version: 1 } } },
    isSnapshotUpdate: true,
    ...common,
  };
  const { sessionId, ...rest } = run(raw);
  assert.deepEqual(rest, {
    type: "file-history-snapshot",
    version: common.version,
    timestamp: common.timestamp,
    isSidechain: false,
    isSnapshotUpdate: true,
  });
  assert.equal(sessionId.length, common.sessionId.length);

  assert.deepEqual(run({ type: "attachment", attachment: { type: "date", date: PROMPT } }), {
    type: "attachment",
    attachment: { type: "date" },
  });
  assert.deepEqual(run({ type: "system", subtype: "turn_duration", durationMs: 5, content: PROMPT }), {
    type: "system",
    subtype: "turn_duration",
  });
});

test("keeps numbers, booleans, version, timestamp, hookName source suffix", () => {
  const out = run(hookSuccess());
  assert.equal(out.type, "attachment");
  assert.equal(out.attachment.type, "hook_success");
  assert.equal(out.version, common.version);
  assert.equal(out.timestamp, common.timestamp);
  assert.equal(out.isSidechain, false);
  assert.equal(out.attachment.hookEvent, "SessionStart");
  assert.equal(out.attachment.exitCode, 2);
  assert.equal(out.attachment.durationMs, 34);

  for (const suffix of ["", ":startup", ":resume", ":compact", ":clear"]) {
    const name = `SessionStart${suffix}`;
    assert.equal(run(hookSuccess({ hookName: name })).attachment.hookName, name);
  }
  const tool = run(hookSuccess({ hookEvent: "PreToolUse", hookName: "PreToolUse:mcp__secret" })).attachment.hookName;
  assert.match(tool, /^[0-9a-f]{8}x*$/);
  assert.equal(tool.length, "PreToolUse:mcp__secret".length);
  assert.ok(!JSON.stringify(run(hookSuccess({ hookEvent: "secret event!" }))).includes("secret event!"));

  const bad = run({ ...hookSuccess(), version: "secret-version", timestamp: "secret time" });
  assert.equal("version" in bad, false);
  assert.equal("timestamp" in bad, false);

  const stop = run(stopSummary);
  assert.equal(stop.subtype, "stop_hook_summary");
  assert.equal(stop.hookCount, 1);
  assert.equal(stop.preventedContinuation, true);
  assert.equal(stop.hookInfos[0].durationMs, 5);
  assert.equal(stop.hookErrors[0].length, "hidden hook failure".length);

  assert.deepEqual(run(boundary).compactMetadata, {
    trigger: "manual",
    preTokens: 100,
    postTokens: 10,
    cumulativeDroppedTokens: 90,
  });

  const listing = run(skillListing).attachment;
  assert.equal(listing.skillCount, 1);
  assert.equal(listing.isInitial, true);
  assert.equal(listing.names[0].length, SKILL.length);

  const cost = run(costState);
  assert.equal(cost.totalCostUSD, 1.5);
  assert.equal(cost.totalLinesAdded, 7);
  assert.deepEqual(cost.modelUsage, { "claude-fake-1": { costUSD: 1, inputTokens: 5 } });
});

test("compact summary keeps the prefix and length", () => {
  const out = run(compactSummary);
  assert.equal(out.isCompactSummary, true);
  assert.equal(out.message.role, "user");
  assert.equal(out.message.content.length, compactSummary.message.content.length);
  assert.ok(out.message.content.startsWith(PREFIX));
  assert.match(out.message.content.slice(PREFIX.length), /^[0-9a-f]{8}x*$/);
});

test("other user records keep only role and filled content or block types", () => {
  const text = run(userPrompt);
  assert.deepEqual(Object.keys(text.message).sort(), ["content", "role"]);
  assert.equal(text.message.content.length, PROMPT.length);

  const blocks = [
    { type: "text", text: PROMPT },
    { type: "tool_result", tool_use_id: "toolu_secret", content: OUTPUT },
  ];
  const out = run({ type: "user", message: { role: "user", content: blocks }, ...common });
  assert.deepEqual(out.message, { role: "user", content: [{ type: "text" }, { type: "tool_result" }] });
});

test("assistant keeps id pseudonym and numeric usage, drops content", () => {
  const out = run(assistant);
  assert.match(out.message.id, /^[0-9a-f]{8}x*$/);
  assert.equal(out.message.id.length, assistant.message.id.length);
  assert.equal(out.message.id, run(assistant).message.id);
  assert.equal(out.requestId.length, assistant.requestId.length);
  assert.equal(out.message.model, "claude-fake-1");
  assert.equal("content" in out.message, false);
  assert.deepEqual(out.message.usage, {
    input_tokens: 1,
    output_tokens: 2,
    cache_creation: { ephemeral_5m_input_tokens: 3, ephemeral_1h_input_tokens: 4 },
  });

  const model = (name: string) => run({ type: "assistant", message: { id: "msg_fake", model: name } }).message.model;
  assert.equal(model("<synthetic>"), "<synthetic>");
  assert.match(model("my-private-model"), /^[0-9a-f]{8}x*$/);
});

test("output passes the leak rule", () => {
  // The checker itself must reject leaks in values and in keys, or the checks below prove nothing.
  const hook = (a: Obj) => ({ type: "attachment", attachment: { type: "hook_success", ...a } });
  const leaky: Obj[] = [
    { type: "user", message: { role: "user", content: "plain text" } },
    { type: "user", isCompactSummary: true, message: { role: "user", content: `${PREFIX} with real words` } },
    { type: "user", cwd: "abc" },
    { type: "user", "/home/fake/file": true },
    { type: "user", snapshot: {} },
    { type: "user", message: { secretname: 1 } },
    { type: "assistant", message: { usage: { "some-file.ts": 1 } } },
    { type: "cost-state", modelUsage: { "my-private-model": { costUSD: 1 } } },
    hook({ command: COMMAND }),
    hook({ hookEvent: "PreToolUse", hookName: "PreToolUse:Bash" }),
    hook({ hookEvent: "SecretName" }),
    { type: "attachment", attachment: { type: "skill_listing", names: [SKILL] } },
  ];
  leaky.forEach((record, i) => assert.notDeepEqual(leaks(record), [], `leaky case ${i} was not caught`));

  for (const raw of shapes) {
    const out = run(raw);
    assert.deepEqual(leaks(out), [], JSON.stringify(out));
    // Anonymizing must not change what the parser sees the record as.
    assert.equal(decode(out)?.kind, decode(raw)?.kind, JSON.stringify(out));
  }
});
